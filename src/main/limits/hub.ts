// Plan limits through the person's own CLIProxyAPI hub, the route T3 Code uses (t3code
// apps/server/src/usage/cliproxyApi.ts). The hub's management key can control the whole hub, so only two kinds of
// request ever leave here: the account list, and one account's usage page through the hub's api-call. Never a model
// call, and never an auth file: Meta's usage needs its sign-in itself, so Meta is read from Muse alone.
import { LIMIT_TOOLS, TOOLS } from "@shared/tool-table";
import { sourceTool, type HubAccount, type HubTool, type LimitReading, type LimitSourceId, type LimitState, type LimitWindow, type ToolLimitStatus } from "@shared/types";
import { redact } from "../accounts/keystore";
import { madeUpHome } from "../tools";
import { accountHash, normalizeClaudeReport } from "./claude";
import { normalizeCodexLimits } from "./codex";
import { normalizeGrokBilling } from "./grok";
import { normalizeKimiUsage } from "./kimi";

export type HubFetch = (url: string, init: { method: "GET" | "POST"; headers: Record<string, string>; body?: string; redirect: "error"; signal: AbortSignal }) => Promise<{ status: number; body?: ReadableStream<Uint8Array> | null; json(): Promise<unknown> }>;
export interface Hub { url: string; key: string }
/** A listed account with what reading it needs; only its `HubAccount` part leaves the main process. */
export interface HubEntry extends HubAccount { authIndex: string; email?: string; chatgptAccountId?: string; projectId?: string; seeded?: true }

const PROVIDER = new Map<unknown, HubTool>(LIMIT_TOOLS.flatMap((t) => (TOOLS[t].hub ? [[TOOLS[t].hub, t as HubTool] as const] : [])));

/** One tool's usage page: the request the hub sends for an account, and how its reply reads. */
interface Route { service: string; method: "GET" | "POST"; url: string; header: Record<string, string>; read(body: unknown): LimitState }
/** Toolstat goes by its own name; "xai-grok-cli" below is the kind of sign-in, not the app. */
const APP = "Toolstat";
const ROUTES: Record<HubTool, Route> = {
  claude: { service: "Anthropic", method: "GET", url: "https://api.anthropic.com/api/oauth/usage", header: { Authorization: "Bearer $TOKEN$", "anthropic-beta": "oauth-2025-04-20" }, read: normalizeHubClaude },
  codex: {
    service: "ChatGPT", method: "GET", url: "https://chatgpt.com/backend-api/wham/usage", read: normalizeHubCodex,
    header: { Authorization: "Bearer $TOKEN$", "Content-Type": "application/json", "OpenAI-Beta": "codex-1", Originator: APP, "User-Agent": APP },
  },
  kimi: { service: "Kimi", method: "GET", url: "https://api.kimi.com/coding/v1/usages", header: { Authorization: "Bearer $TOKEN$" }, read: normalizeHubKimi },
  grok: {
    service: "xAI", method: "GET", url: "https://cli-chat-proxy.grok.com/v1/billing?format=credits", read: normalizeGrokBilling,
    header: { Authorization: "Bearer $TOKEN$", "x-xai-token-auth": "xai-grok-cli", accept: "*/*", "user-agent": APP },
  },
  // The one request sent under the name Google's own app uses, the only form known to work.
  // The daily host, as the agy CLI uses: the prod host can lag after a reset.
  antigravity: {
    service: "Google", method: "POST", url: "https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary", read: normalizeHubAntigravity,
    header: { Authorization: "Bearer $TOKEN$", "Content-Type": "application/json", "User-Agent": "antigravity/hub/2.23.0 darwin/arm64" },
  },
};
/** The one header a usage page may add to its route's own: the Codex account's ChatGPT workspace. */
const CODEX_WORKSPACE = "Chatgpt-Account-Id";
/**
 * Where the hub answers each request, newest first. CLIProxyAPI closes its v0 addresses on 1 January 2027
 * (its README); a hub from before v8 knows only those and answers 404 to the new ones.
 */
const HUB_PATHS: Record<string, readonly string[]> = {
  "auth-files": ["/v8/management/credentials", "/v0/management/auth-files"],
  "api-call": ["/v8/management/requests/api-call", "/v0/management/api-call"],
};
const API_CALL_FIELDS = new Set(["auth_index", "method", "url", "header", "data"]);
const AUTH_INDEX = /^[\w-]{1,64}$/;
const TIMEOUT_MS = 15_000;
const MAX_REPLY_BYTES = 8 * 1024 * 1024;

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** The hub's address as an origin: https, or http on this computer, with no user name or password. null when it isn't one. */
export function parseHubUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  try {
    const u = new URL(raw.trim());
    // The management key travels in every request, so it never crosses a network in plain text.
    return (u.protocol === "https:" || (u.protocol === "http:" && LOOPBACK.has(u.hostname))) && !u.username && !u.password ? u.origin : null;
  } catch { return null; }
}

/** The one POST's body: the account's project and nothing else. */
function onlyProject(data: unknown): boolean {
  try {
    const d = typeof data === "string" ? JSON.parse(data) : null;
    return isObj(d) && Object.keys(d).join() === "project" && typeof d.project === "string";
  } catch { return false; }
}

/** Exactly the route's header, plus a string workspace id on the Codex route. */
function onlyRouteHeader(route: Route, header: unknown): boolean {
  if (!isObj(header)) return false;
  const keys = Object.keys(header).filter((k) => !(route === ROUTES.codex && k === CODEX_WORKSPACE && typeof header[k] === "string"));
  return keys.length === Object.keys(route.header).length && keys.every((k) => header[k] === route.header[k]);
}

function allowed(path: string, body: unknown): boolean {
  if (path === "auth-files") return body === undefined;
  if (path !== "api-call" || !isObj(body) || !Object.keys(body).every((k) => API_CALL_FIELDS.has(k))) return false;
  const route = Object.values(ROUTES).find((r) => r.url === body.url && r.method === body.method);
  return !!route && onlyRouteHeader(route, body.header) && (route.method === "POST" ? onlyProject(body.data) : body.data === undefined);
}

/** A hub failure in Toolstat's own words, the only kind shown or copied. */
export class HubError extends Error {}

/** What the Accounts page and the diagnostics say about a failed hub list. */
export const hubReason = (e: unknown): string => (e instanceof HubError ? e.message : "The hub's account list couldn't be read.");

/** The one way to the hub. Anything but the account list or a usage page is refused before it is sent, and a made-up run sends nothing. */
export async function hubCall(hub: Hub, path: string, body: unknown, f: HubFetch = fetch, signal?: AbortSignal): Promise<unknown> {
  if (madeUpHome()) throw new HubError("A run on made-up data contacts no hub.");
  if (!allowed(path, body)) throw new HubError("Toolstat refused to send that request to the hub.");
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const send = async (address: string) => {
    try {
      const response = await f(new URL(address, hub.url).toString(), {
        method: body === undefined ? "GET" : "POST",
        headers: { Authorization: `Bearer ${hub.key}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        // A redirect would carry the request somewhere the allowlist never saw.
        redirect: "error",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (response.status < 200 || response.status >= 300) void response.body?.cancel().catch(() => {});
      return response;
    } catch (e) {
      if (timeout.aborted) throw new HubError(`The hub didn't answer within ${TIMEOUT_MS / 1000} seconds.`);
      const code = (e as { cause?: { code?: unknown } })?.cause?.code;
      throw new HubError(redact(`Couldn't reach the hub${typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code) ? ` (${code})` : ""}.`, hub.key));
    }
  };
  const [current, old] = HUB_PATHS[path];
  let r = await send(current);
  if (r.status === 404) r = await send(old);
  if (r.status === 401) throw new HubError("The hub refused the management key.");
  if (r.status === 403 || r.status === 404) throw new HubError("The hub doesn't allow management from this computer. Turn on remote-management.allow-remote in its CLIProxyAPI config.");
  if (r.status < 200 || r.status >= 300) throw new HubError(`The hub answered HTTP ${r.status}.`);
  try {
    if (!r.body) return await r.json();
    // Count the decoded bytes, including replies sent without a Content-Length.
    const reader = r.body.getReader(), chunks: Uint8Array[] = [];
    let bytes = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_REPLY_BYTES) {
        void reader.cancel().catch(() => {});
        throw new HubError("The hub's reply was too large to read.");
      }
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder().decode(Buffer.concat(chunks, bytes)));
  } catch (e) {
    if (e instanceof HubError) throw e;
    if (timeout.aborted) throw new HubError(`The hub didn't finish its reply within ${TIMEOUT_MS / 1000} seconds.`);
    throw new HubError("The hub's reply wasn't in the expected form.");
  }
}

/** The hub's switched-on accounts of the tools Toolstat reads through it. */
export async function listHubAccounts(hub: Hub, f?: HubFetch): Promise<HubEntry[]> {
  const body = await hubCall(hub, "auth-files", undefined, f);
  if (!isObj(body) || !Array.isArray(body.files)) throw new HubError("The hub's account list wasn't in the expected form.");
  const indices = new Set<string>();
  return body.files.flatMap((a): HubEntry[] => {
    // `status` is not checked: it can say "disabled" for an account that still reads.
    const tool = isObj(a) && a.disabled !== true ? PROVIDER.get(a.provider) : undefined;
    // The index names the account on disk, where an email never goes; the hub's own id is the sign-in's file name.
    if (!tool || !text(a.id) || typeof a.auth_index !== "string" || !AUTH_INDEX.test(a.auth_index)) return [];
    if (indices.has(a.auth_index)) throw new HubError("The hub listed two accounts with the same index. Check the accounts on the hub.");
    indices.add(a.auth_index);
    const email = text(a.email), chatgptAccountId = text(a.id_token?.chatgpt_account_id), projectId = text(a.project_id);
    return [{ source: `hub:${tool}:${a.auth_index}`, tool, name: text(a.label) ?? email ?? a.id, authIndex: a.auth_index, ...(email ? { email } : {}), ...(chatgptAccountId ? { chatgptAccountId } : {}), ...(projectId ? { projectId } : {}) }];
  });
}

/**
 * Every source to check: this computer's sign-ins, then the hub's accounts; none turned off as a whole in Settings, nor
 * a later sign-in of this computer on an account turned off so, by the account it last reported. A tool whose local limits name no account (agy) is asked only while the hub lists none of its accounts, so one account
 * is never read and drawn twice.
 */
export function limitSources(local: LimitSourceId[], hub: HubEntry[], hidden: string[] = [], account: (s: LimitSourceId) => string | undefined = () => undefined): LimitSourceId[] {
  const shown = (s: LimitSourceId) => !hidden.includes(`${s}/*`), off = new Set<string>();
  return [...local.filter((s) => {
    const tool = sourceTool(s), hash = account(s), id = `${tool}|${hash}`;
    if (hash && !shown(s)) off.add(id);
    return shown(s) && !off.has(id) && (!TOOLS[tool].hubFirst || !hub.some((a) => a.tool === tool));
  }), ...hub.map((a) => a.source).filter(shown)];
}

const HUB_TOOLS = new Set<unknown>(PROVIDER.values());

/** The accounts with readings in limits.json, drawn from them until the hub lists its accounts. */
export function savedHubEntries(keys: string[]): HubEntry[] {
  return keys.flatMap((k): HubEntry[] => {
    const [, tool, index] = /^hub:([a-z]+):(.*)$/.exec(k) ?? [];
    return HUB_TOOLS.has(tool) && AUTH_INDEX.test(index) ? [{ source: k as LimitSourceId, tool: tool as HubTool, name: "", authIndex: index, seeded: true }] : [];
  });
}

/** A failed list is tried again after a minute, then twice as long each time, up to the limit interval. */
export const hubRetryMs = (failures: number, intervalMin: number): number => (failures ? Math.min(60e3 * 2 ** (failures - 1), intervalMin * 60e3) : intervalMin * 60e3);

/** limits.json: each source's last good reading, and the readings of `saved` that `keep` names, such as a hidden account's. */
export function limitsToSave(limits: Record<LimitSourceId, ToolLimitStatus>, saved: Partial<Record<LimitSourceId, LimitReading | null>>, keep: (source: LimitSourceId) => boolean): Partial<Record<LimitSourceId, LimitReading | null>> {
  const out: Partial<Record<LimitSourceId, LimitReading | null>> = Object.fromEntries(Object.values(limits).map((s) => [s.source, s.lastGood]));
  for (const s of Object.keys(saved) as LimitSourceId[]) if (!(s in out) && keep(s)) out[s] = saved[s];
  return out;
}

/** Anthropic's usage page, read as Claude Code's own named windows, so a hub account keeps the direct route's window ids. */
export function normalizeHubClaude(body: unknown): LimitState {
  if (!isObj(body)) return { kind: "unrecognised", detail: "Anthropic's usage page had an unexpected shape." };
  const { limits, ...named } = body;
  const model_scoped = (Array.isArray(limits) ? limits : [])
    .filter((r) => r?.kind === "weekly_scoped" && typeof r.scope?.model?.display_name === "string")
    .map((r) => ({ display_name: r.scope.model.display_name, utilization: r.percent, resets_at: r.resets_at }));
  return normalizeClaudeReport({ rate_limits: model_scoped.length ? { ...named, model_scoped } : named }, true);
}

/** ChatGPT's usage page, read as Codex's own rate-limit snapshot. */
export function normalizeHubCodex(body: unknown): LimitState {
  if (!isObj(body)) return { kind: "unrecognised", detail: "ChatGPT's usage page had an unexpected shape." };
  const window = (w: unknown) => (isObj(w) ? { usedPercent: w.used_percent, resetsAt: w.reset_at, windowDurationMins: typeof w.limit_window_seconds === "number" ? w.limit_window_seconds / 60 : null } : null);
  const rl = isObj(body.rate_limit) ? body.rate_limit : {};
  return normalizeCodexLimits({ rateLimits: { planType: body.plan_type, primary: window(rl.primary_window), secondary: window(rl.secondary_window) } });
}

/** Kimi's usage page, read as the Kimi Code CLI's own usage ("limit_5h" there is "limit5h"), so both routes share window ids. */
export function normalizeHubKimi(body: unknown): LimitState {
  if (!isObj(body)) return { kind: "unrecognised", detail: "Kimi's usage page had an unexpected shape." };
  const usages = Object.entries(isObj(body.usages) ? body.usages : {}).map(([k, w]) => [k.replace(/_(\w)/g, (_, c: string) => c.toUpperCase()), { usedRatio: w?.used_ratio, resetAt: w?.reset_time }]);
  return normalizeKimiUsage({ data: { kind: "ok", quota: { usages: Object.fromEntries(usages) } } });
}

const AG_WINDOW = new Map<unknown, [string, number]>([["weekly", ["Weekly", 10080]], ["5h", ["Session (5 hours)", 300]]]);

/**
 * Antigravity's quota summary: one row per bucket of every model group, such as "Weekly, Gemini Models". A switched-off
 * bucket, or one without a remaining fraction, draws no row, as in T3 Code.
 */
export function normalizeHubAntigravity(body: unknown): LimitState {
  if (!isObj(body) || !Array.isArray(body.groups)) return { kind: "unrecognised", detail: "Antigravity's quota summary had an unexpected shape." };
  const windows = body.groups.flatMap((g) => (isObj(g) && Array.isArray(g.buckets) ? g.buckets : []).flatMap((b): LimitWindow[] => {
    if (!isObj(b) || b.disabled === true || !text(b.bucketId) || !fin(b.remainingFraction)) return [];
    const [label, mins] = AG_WINDOW.get(b.window) ?? [text(b.displayName) ?? "Quota", null];
    const reset = Date.parse(b.resetTime);
    return [{ id: `ag:${b.bucketId}`, label: [label, text(g.displayName)].filter(Boolean).join(", "), usedPercent: Math.max(0, Math.min(100, (1 - b.remainingFraction) * 100)), resetsAt: reset > 0 ? reset : null, windowMins: mins }];
  }));
  return windows.length ? { kind: "rows", windows } : { kind: "no-limits", detail: "Antigravity reported no quota for this account." };
}

/** One account's limits. `hashKey` names the account as the direct readers do, so readings of two accounts are never paced as one. */
export async function readHubAccount(hub: Hub, a: HubEntry, hashKey: Buffer, signal?: AbortSignal, f?: HubFetch): Promise<{ state: LimitState; account?: string }> {
  if (a.seeded) return { state: { kind: "error", detail: "The hub hasn't listed its accounts yet, so this one wasn't read." } };
  const route = ROUTES[a.tool];
  if (route.method === "POST" && !a.projectId) return { state: { kind: "no-limits", detail: "The hub has no project for this Antigravity account." } };
  const header = { ...route.header, ...(a.tool === "codex" && a.chatgptAccountId ? { [CODEX_WORKSPACE]: a.chatgptAccountId } : {}) };
  const call = { auth_index: a.authIndex, method: route.method, url: route.url, header, ...(route.method === "POST" ? { data: JSON.stringify({ project: a.projectId }) } : {}) };
  let reply: unknown;
  try { reply = await hubCall(hub, "api-call", call, f, signal); }
  catch (e) { return { state: { kind: "error", detail: (e as Error).message } }; }
  if (!isObj(reply) || typeof reply.status_code !== "number") return { state: { kind: "unrecognised", detail: "The hub's reply wasn't in the expected form." } };
  const code = reply.status_code;
  // The hub answers 200 itself and carries the service's own status inside.
  if (code === 401 || code === 403) return { state: { kind: "signed-out", detail: "The hub's sign-in for this account was refused. Sign it in again on the hub." } };
  if (code < 200 || code >= 300) return { state: { kind: "error", detail: `${route.service} answered HTTP ${code} through the hub.` } };
  let body: unknown;
  try { body = JSON.parse(String(reply.body)); } catch { return { state: { kind: "unrecognised", detail: `${route.service}'s usage page wasn't JSON.` } }; }
  const account = accountHash({ email: a.email }, hashKey);
  return { state: route.read(body), ...(account ? { account } : {}) };
}
