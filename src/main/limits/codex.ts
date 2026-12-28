// Codex limits through `codex app-server`. Only read methods are sent;
// anything else is refused before it reaches the child.
import { accountHash } from "./claude";
import type { LimitState, LimitWindow } from "@shared/types";
import { failedState, spawnJson, toolEnv } from "./proc";

const ALLOWED = new Set(["initialize", "initialized", "account/read", "account/rateLimits/read"]);

/**
 * The plans whose weekly Codex allowance Skydive shares, by Codex's own names: Pro 100, Pro 200, Pro 500 and Business
 * Premium. Skydive has no limit of its own there. https://help.openai.com/en/articles/12642688 (December 2026)
 */
const SKYDIVE_PLANS = new Set<unknown>(["prolite", "pro", "promax", "self_serve_business_prolite"]);

const minsLabel = (m: number | null) =>
  m == null ? "Window" : m === 300 ? "Session (5 hours)" : m === 10080 ? "Weekly" : m % 1440 === 0 ? `${m / 1440}-day` : m % 60 === 0 ? `${m / 60}-hour` : `${m}-minute`;

export function normalizeCodexLimits(r: unknown): LimitState {
  if (!r || typeof r !== "object") return { kind: "unrecognised", detail: "Codex answered with an unexpected shape." };
  const res = r as any;
  const snaps: [string, any][] = res.rateLimitsByLimitId && typeof res.rateLimitsByLimitId === "object" ? Object.entries(res.rateLimitsByLimitId) : [];
  if (!snaps.length && res.rateLimits) snaps.push(["codex", res.rateLimits]);
  if (!snaps.length) return { kind: "no-limits", detail: "Codex reported no limit windows for this account." };
  const windows: LimitWindow[] = [];
  for (const [id, s] of snaps) {
    if (!s || typeof s !== "object") continue;
    const name = typeof s.limitName === "string" && s.limitName && s.limitId !== "codex" ? `${s.limitName}, ` : "";
    for (const key of ["primary", "secondary"]) {
      const w = s[key];
      if (w == null) continue; // not reported: not drawn
      if (typeof w !== "object") return { kind: "unrecognised", detail: "A Codex limit window had an unexpected shape." };
      const mins = typeof w.windowDurationMins === "number" ? w.windowDurationMins : null;
      const pct = typeof w.usedPercent === "number" && Number.isFinite(w.usedPercent) ? Math.max(0, Math.min(100, w.usedPercent)) : null;
      const reset = typeof w.resetsAt === "number" && Number.isFinite(w.resetsAt) ? w.resetsAt * 1000 : null;
      const limit = s.limitId ?? id, skydive = limit === "codex" && mins === 10080 && SKYDIVE_PLANS.has(s.planType);
      windows.push({ id: `${limit}:${key}`, label: name + minsLabel(mins), usedPercent: pct, resetsAt: reset, windowMins: mins, ...(skydive ? { skydive } : {}) });
    }
  }
  if (!windows.length) return { kind: "no-limits", detail: "Codex reported no limit windows for this account." };
  return { kind: "rows", windows };
}

/** `hashKey` turns the signed-in account into a private fingerprint, so readings of two accounts are never paced as one. */
export async function readCodexLimits(toolPath: string, cwd: string, appVersion: string, timeoutMs = 30_000, signal?: AbortSignal, hashKey?: Buffer, home?: string): Promise<{ state: LimitState; version: string | null; account?: string }> {
  const p = spawnJson(toolPath, ["app-server"], { cwd, env: toolEnv("codex", toolPath, home), signal, name: "Codex" });
  let id = 0;
  const deadline = Date.now() + timeoutMs;
  const left = () => Math.max(1000, deadline - Date.now());
  const call = async (method: string, params?: unknown): Promise<any> => {
    if (!ALLOWED.has(method)) throw new Error(`refusing to send ${method}`);
    const msg = { id: ++id, method, ...(params !== undefined ? { params } : {}) };
    const reply = p.next((m) => m?.id === msg.id, left(), `its reply to ${method}`);
    p.send(msg);
    return reply;
  };
  let version: string | null = null;
  let account: string | undefined;
  try {
    const init = await call("initialize", { clientInfo: { name: "toolstat", title: "Toolstat", version: appVersion }, capabilities: null });
    if (init.error) return { state: { kind: "error", detail: `Codex would not start: ${init.error.message ?? "error"}` }, version };
    version = typeof init.result?.userAgent === "string" ? init.result.userAgent.match(/\d+\.\d+\.\d+/)?.[0] ?? null : null;
    p.send({ method: "initialized" });
    const acct = await call("account/read", { refreshToken: false });
    if (acct.error) return { state: { kind: "error", detail: `Codex account check failed: ${acct.error.message ?? "error"}` }, version };
    if (acct.result?.account === null) return { state: { kind: "signed-out", detail: "Codex has no sign-in on this computer." }, version };
    if (typeof acct.result?.account !== "object" || Array.isArray(acct.result.account)) return { state: { kind: "unrecognised", detail: "Codex answered the account check in an unexpected format." }, version };
    if (acct.result?.account?.type === "apiKey") return { state: { kind: "no-limits", detail: "Codex is using an API key, which has no plan limits." }, version };
    account = hashKey && accountHash(acct.result?.account, hashKey);
    const rl = await call("account/rateLimits/read");
    if (rl.error) return { state: { kind: "error", detail: `Codex limits unavailable: ${rl.error.message ?? "error"}` }, version, account };
    return { state: normalizeCodexLimits(rl.result), version, ...(account ? { account } : {}) };
  } catch (e) {
    return { state: failedState(p, e), version, account };
  } finally {
    await p.stop();
  }
}
