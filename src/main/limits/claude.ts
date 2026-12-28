// Claude Code limits through the installed CLI's `get_usage` control request, the route T3 Code uses
// (t3code apps/server/src/provider/ClaudeProvider.ts, probeClaudeCapabilities). No user message is ever
// sent, so no chat turn can start; the CLI answers from its own usage service.
import { createHmac } from "node:crypto";
import type { LimitFreshness, LimitState, LimitWindow } from "@shared/types";
import { TOOLS } from "@shared/tool-table";
import { failedState, spawnJson, toolEnv } from "./proc";

export const CLAUDE_ARGS = [
  "--output-format", "stream-json", "--verbose", "--input-format", "stream-json", "--max-turns=1",
  "--strict-mcp-config", "--no-session-persistence", "--settings",
  '{"disableAllHooks":true,"remoteControlAtStartup":false,"autoUploadSessions":false,"agentPushNotifEnabled":false,"inputNeededNotifEnabled":false}',
];

export const CLAUDE_ENV = { ENABLE_CLAUDEAI_MCP_SERVERS: "false", CLAUDE_CODE_AUTO_CONNECT_IDE: "0", CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL: "1" };

const KIND_LABEL: Record<string, string> = { session: "Session (5 hours)", weekly_all: "Weekly, all models" };

/**
 * Map the documented usage_report. Absent or null values stay absent; nothing is invented.
 * `subscriber`: the session's account has a subscription plan. For a subscriber, missing limit rows mean
 * the reading failed this time (seen offline, where Claude Code returns `limits: null`), not that the
 * plan has no limits.
 */
export function normalizeClaudeReport(report: unknown, subscriber = false): LimitState {
  if (report === undefined) return { kind: "unrecognised", detail: "Claude Code answered /usage without a usage report." };
  if (!report || typeof report !== "object") return { kind: "unrecognised", detail: "The usage report had an unexpected shape." };
  const rl = (report as any).rate_limits;
  if (rl === null) return { kind: "no-limits", detail: "Claude Code reports no plan usage for this account, as with API-key or cloud-provider billing." };
  if (!rl || typeof rl !== "object") return { kind: "unrecognised", detail: "The usage report has no rate_limits section." };
  if (rl.limits === undefined) return namedWindows(rl, subscriber);
  const missing = rl.limits === null || (Array.isArray(rl.limits) && rl.limits.length === 0);
  if (missing && subscriber) return { kind: "error", detail: "Claude Code couldn't fetch your plan limits this time (offline, or its usage service didn't answer)." };
  if (rl.limits === null) return { kind: "no-limits", detail: "Claude Code reported no limit rows." };
  if (!Array.isArray(rl.limits)) return { kind: "unrecognised", detail: "The limit rows had an unexpected shape." };
  if (rl.limits.length === 0) return { kind: "no-limits", detail: "The server reported no limit meters." };
  const windows: LimitWindow[] = [];
  for (const [i, r] of (rl.limits as any[]).entries()) {
    if (!r || typeof r !== "object" || typeof r.kind !== "string") return { kind: "unrecognised", detail: "A limit row had an unexpected shape." };
    const pct = typeof r.percent === "number" && Number.isFinite(r.percent) ? Math.max(0, Math.min(100, r.percent)) : null;
    const reset = typeof r.resets_at === "string" ? Date.parse(r.resets_at) : null;
    const scope = r.scope?.model?.display_name ?? r.scope?.surface?.display_name ?? null;
    const label = KIND_LABEL[r.kind] ?? (r.kind === "weekly_scoped" && scope ? `Weekly, ${scope}` : scope ? `${r.kind.replace(/_/g, " ")}, ${scope}` : r.kind.replace(/_/g, " "));
    windows.push({ id: `${r.kind}:${scope ?? i}`, label, usedPercent: pct, resetsAt: reset != null && Number.isFinite(reset) ? reset : null, windowMins: r.kind === "session" ? 300 : r.group === "weekly" ? 10080 : null });
  }
  return { kind: "rows", windows };
}

// Named windows, seen on 2.1.308, which no longer sends the `limits` rows. Ids match the
// rows' ids so a reading keeps its identity across the change. Unnamed codename fields are skipped.
const NAMED: [key: string, id: string, label: string, mins: number][] = [
  ["five_hour", "session:0", "Session (5 hours)", 300],
  ["seven_day", "weekly_all:1", "Weekly, all models", 10080],
  ["seven_day_opus", "weekly_scoped:Opus", "Weekly, Opus", 10080],
  ["seven_day_sonnet", "weekly_scoped:Sonnet", "Weekly, Sonnet", 10080],
];

const usd = (v: number) => `$${v.toFixed(2)}`;

function namedWindows(rl: any, subscriber: boolean): LimitState {
  const window = (w: any, id: string, label: string, mins: number): LimitWindow | null => {
    if (!w || typeof w !== "object") return null;
    const pct = typeof w.utilization === "number" && Number.isFinite(w.utilization) ? Math.max(0, Math.min(100, w.utilization)) : null;
    const reset = typeof w.resets_at === "string" ? Date.parse(w.resets_at) : NaN;
    return { id, label, usedPercent: pct, resetsAt: Number.isFinite(reset) ? reset : null, windowMins: mins };
  };
  const windows = NAMED.map(([k, id, label, mins]) => window(rl[k], id, label, mins));
  if (Array.isArray(rl.model_scoped)) {
    for (const m of rl.model_scoped) if (typeof m?.display_name === "string") windows.push(window(m, `weekly_scoped:${m.display_name}`, `Weekly, ${m.display_name}`, 10080));
  }
  // Money limits: a window that states its dollar cap, such as the organisation spend limit 2.1.308 sends under a
  // codename. It is labelled by what it reports (dollars), never by guessing what the codename means.
  for (const [k, v] of Object.entries(rl)) {
    const w = v as any;
    if (NAMED.some(([n]) => n === k) || !w || typeof w !== "object" || typeof w.limit_dollars !== "number" || !Number.isFinite(w.limit_dollars)) continue;
    const row = window(w, `spend:${k}`, "Spend limit", 0);
    if (!row) continue;
    row.windowMins = null;
    if (typeof w.used_dollars === "number") row.note = `${usd(w.used_dollars)} of ${usd(w.limit_dollars)} used`;
    windows.push(row);
  }
  // Usage credits: what was spent beyond the plan's limits. A percent only when the reply gives a cap.
  const used = rl.spend?.used;
  if (used && typeof used.amount_minor === "number" && typeof used.exponent === "number" && used.currency === "USD" && rl.extra_usage?.credits_ever_enabled !== false) {
    const cap = rl.spend.limit;
    const capUsd = cap && typeof cap.amount_minor === "number" && typeof cap.exponent === "number" ? cap.amount_minor / 10 ** cap.exponent : null;
    const spent = used.amount_minor / 10 ** used.exponent;
    const amount = `${usd(spent)}${capUsd ? ` of ${usd(capUsd)}` : ""} used`;
    const off = rl.spend.enabled === false || rl.extra_usage?.is_enabled === false;
    const why = rl.spend.disabled_reason ?? rl.extra_usage?.disabled_reason;
    windows.push({ id: "credits", label: "Usage credits", usedPercent: capUsd ? Math.max(0, Math.min(100, (spent / capUsd) * 100)) : null, resetsAt: null, windowMins: null, note: off ? (spent ? `Off · ${amount}` : "Off") : amount, ...(off && typeof why === "string" && why ? { why: why.replace(/_/g, " ") } : {}) });
  }
  const rows = windows.filter((w): w is LimitWindow => w !== null);
  if (rows.length) return { kind: "rows", windows: rows };
  return subscriber
    ? { kind: "error", detail: "Claude Code couldn't fetch your plan limits this time (offline, or its usage service didn't answer)." }
    : { kind: "no-limits", detail: "Claude Code reported no limit rows." };
}

/**
 * The /usage report has no source time or cache indicator (checked on 2.1.303), and offline Claude Code
 * still returned rows, so a successful read never establishes that the numbers are fresh.
 */
export const CLAUDE_FRESHNESS: LimitFreshness = { kind: "unknown" };

export interface ClaudeReadResult {
  state: LimitState;
  version: string | null;
  /** An unrecognised reply's field names, never values: enough to see what a new Claude Code version changed (as 2.1.308 did). */
  fields?: string[];
  /** A keyed hash of the signed-in email and organization; the email itself is never kept. */
  account?: string;
}

/** Keyed with this install's own secret, so a saved hash cannot be matched against a guessed email elsewhere. */
export const accountHash = (account: { email?: unknown; organization?: unknown } | undefined, key: Buffer): string | undefined =>
  typeof account?.email === "string" && account.email ? createHmac("sha256", key).update(`${account.email}\n${String(account.organization ?? "")}`).digest("hex").slice(0, 16) : undefined;

/**
 * Map a `get_usage` reply. `rate_limits_available: false` means the CLI has no plan reading: for a
 * subscriber that is a failed reading (offline). A hub or API token can mask a saved plan sign-in.
 */
export function normalizeClaudeUsage(reply: any, subscriber: boolean): LimitState {
  if (!reply || typeof reply !== "object") return { kind: "unrecognised", detail: "Claude Code answered the usage request with an unexpected shape." };
  if (reply.rate_limits_available === false) {
    return subscriber
      ? { kind: "error", detail: "Claude Code couldn't fetch your plan limits this time (offline, or its usage service didn't answer)." }
      : { kind: "no-limits", detail: "Claude Code isn't reporting plan limits. A hub or API token can hide them. To check your plan, switch Claude Code to your plan sign-in and press Retry." };
  }
  return normalizeClaudeReport({ rate_limits: reply.rate_limits }, subscriber);
}

/** A Main reading saved before Main meant the default sign-in may belong to another account: it is read again instead. */
export function withoutOldMain<T extends { claude?: { defaultSignIn?: true } | null }>(saved: T): T {
  return saved.claude && !saved.claude.defaultSignIn ? { ...saved, claude: undefined } : saved;
}

/**
 * `home` reads another Claude Code folder, as T3 Code reads a second account: CLAUDE_CONFIG_DIR points the CLI at
 * that folder's sign-in while HOME, and with it the macOS keychain, stays as it is. `hashKey` names the account.
 * Claude Code puts a key in its environment before the plan it is signed in to, so it is asked without one first
 * (seen on 2.1.357). Codex and Grok keep to their sign-in.
 */
export async function readClaudeLimits(toolPath: string, cwd: string, timeoutMs = 45_000, signal?: AbortSignal, who: { home?: string; hashKey?: Buffer } = {}): Promise<ClaudeReadResult> {
  const env = toolEnv("claude", toolPath, who.home, CLAUDE_ENV), plan = { ...env };
  for (const k of TOOLS.claude.env!) delete plan[k];
  const r = await askClaude(toolPath, cwd, plan, timeoutMs, signal, who.hashKey);
  return r.state.kind === "signed-out" && TOOLS.claude.env!.some((k) => env[k]) ? askClaude(toolPath, cwd, env, timeoutMs, signal, who.hashKey) : r;
}

async function askClaude(toolPath: string, cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number, signal?: AbortSignal, hashKey?: Buffer): Promise<ClaudeReadResult> {
  const p = spawnJson(toolPath, CLAUDE_ARGS, { cwd, env, signal, name: "Claude Code" });
  const deadline = Date.now() + timeoutMs;
  const left = () => Math.max(1000, deadline - Date.now());
  let version: string | null = null;
  let account: string | undefined;
  const control = async (id: string, request: object, what: string) => {
    const reply = p.next((m) => m?.type === "control_response" && m.response?.request_id === id, left(), what);
    p.send({ type: "control_request", request_id: id, request });
    return (await reply).response;
  };
  try {
    const init = await control("toolstat-init", { subtype: "initialize" }, "its startup reply");
    if (init?.subtype !== "success") return { state: { kind: "error", detail: "Claude Code did not start its session." }, version };
    const info = init.response ?? {};
    version = typeof info.claude_code_version === "string" ? info.claude_code_version.match(/\d+\.\d+\.\d+/)?.[0] ?? null : null;
    // Signed out means neither a sign-in token nor an API key. A Console sign-in reports tokenSource "none"
    // with apiKeySource "/login managed key" (seen on 2.1.303); that account is signed in.
    const keySource = info.account?.apiKeySource;
    if (info.account?.tokenSource === "none" && (keySource == null || keySource === "none")) return { state: { kind: "signed-out", detail: "Claude Code has no sign-in on this computer." }, version };
    account = hashKey && accountHash(info.account, hashKey);
    const usage = await control("toolstat-usage", { subtype: "get_usage", skipBehaviors: true }, "its usage reply");
    if (usage?.subtype !== "success") return { state: /unsupported/i.test(String(usage?.error)) ? { kind: "old-version", detail: "This Claude Code version can't report its limits." } : { kind: "error", detail: `Claude Code couldn't read its usage: ${usage?.error ?? "no reason given"}` }, version, account };
    const state = normalizeClaudeUsage(usage.response, typeof info.account?.subscriptionType === "string");
    const limits = usage.response?.rate_limits;
    const fields = state.kind === "unrecognised" && limits && typeof limits === "object" && !Array.isArray(limits)
      ? Object.keys(limits).filter((k) => /^[a-z][a-z0-9_]{0,63}$/.test(k)).slice(0, 50) : undefined;
    return { state, version, ...(account ? { account } : {}), ...(fields ? { fields } : {}) };
  } catch (e) {
    return { state: failedState(p, e), version, account };
  } finally {
    await p.stop();
  }
}
