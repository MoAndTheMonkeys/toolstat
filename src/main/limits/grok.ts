// Grok limits through the installed CLI's agent protocol (ACP over stdio, `grok agent --no-leader stdio`).
// Only `initialize`, `_x.ai/auth/check_subscription` and `_x.ai/billing` are sent; no session is created, so
// no chat message and no model call. Probed live on Grok 1.0.70.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { LimitState, LimitWindow } from "@shared/types";
import { defaultHome } from "../tools";
import { failedState, spawnJson, toolEnv } from "./proc";

const ALLOWED = new Set(["initialize", "_x.ai/auth/check_subscription", "_x.ai/billing"]);

/**
 * Note on a period Grok names without a percentage. xAI leaves the field out below 1%: it never
 * sends 0, and a period's first percentage is 1. The poller rechecks such a window when Grok is used.
 */
export const PERCENT_PENDING = "Under 1% so far";

/** The host a Grok CLI sends its model calls to when its config points it at another endpoint, such as a CLIProxy hub. */
export function grokRoutedVia(toml: string): string | null {
  let section = "";
  for (const line of toml.split(/\r?\n/)) {
    const head = line.match(/^\s*\[([^\]]+)\]\s*(?:#.*)?$/);
    if (head) { section = head[1].trim(); continue; }
    const url = section === "endpoints" ? line.match(/^\s*models_base_url\s*=\s*(["'])(.+?)\1/)?.[2] : undefined;
    if (url) { try { return new URL(url).host; } catch { return null; } }
  }
  return null;
}

function routedVia(configPath: string): string | null {
  try { return grokRoutedVia(readFileSync(configPath, "utf8")); } catch { return null; }
}

const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const PERIOD: Record<string, string> = { USAGE_PERIOD_TYPE_WEEKLY: "Weekly", USAGE_PERIOD_TYPE_MONTHLY: "Monthly", USAGE_PERIOD_TYPE_DAILY: "Daily" };

/** Map the `_x.ai/billing` result. The allowance is one percentage over the current period. */
export function normalizeGrokBilling(r: unknown): LimitState {
  const c = (r as any)?.config;
  if (!c || typeof c !== "object") return { kind: "unrecognised", detail: "Grok answered its billing request without a billing section." };
  const windows: LimitWindow[] = [];
  const start = Date.parse(c.currentPeriod?.start), end = Date.parse(c.currentPeriod?.end);
  const mins = Number.isFinite(start) && Number.isFinite(end) && end > start ? Math.round((end - start) / 60e3) : null;
  const period = { id: "grok:period", label: PERIOD[c.currentPeriod?.type] ?? "Usage allowance", resetsAt: Number.isFinite(end) ? end : null, windowMins: mins };
  if (fin(c.creditUsagePercent)) windows.push({ ...period, usedPercent: Math.max(0, Math.min(100, c.creditUsagePercent)) });
  else if (c.creditUsagePercent !== undefined) return { kind: "unrecognised", detail: "Grok reported its usage percentage in an unexpected format." };
  else if (period.resetsAt != null) windows.push({ ...period, usedPercent: null, note: PERCENT_PENDING });
  const cap = c.onDemandCap?.val, used = c.onDemandUsed?.val;
  if (fin(cap) && cap > 0 && fin(used)) windows.push({ id: "grok:on-demand", label: "On-demand", usedPercent: Math.max(0, Math.min(100, (100 * used) / cap)), resetsAt: null, windowMins: null });
  if (!windows.length) return { kind: "no-limits", detail: "Grok reported no usage allowance for this account." };
  return { kind: "rows", windows };
}

export async function readGrokLimits(toolPath: string, cwd: string, appVersion: string, timeoutMs = 30_000, signal?: AbortSignal, home?: string): Promise<{ state: LimitState; version: string | null }> {
  const p = spawnJson(toolPath, ["agent", "--no-leader", "stdio"], { cwd, env: toolEnv("grok", toolPath, home), signal, name: "Grok" });
  let id = 0, version: string | null = null;
  const deadline = Date.now() + timeoutMs;
  const call = async (method: string, params: unknown): Promise<any> => {
    if (!ALLOWED.has(method)) throw new Error(`refusing to send ${method}`);
    const msg = { jsonrpc: "2.0", id: ++id, method, params };
    const reply = p.next((m) => m?.id === msg.id && !m.method, Math.max(1000, deadline - Date.now()), `its reply to ${method}`);
    p.send(msg);
    return reply;
  };
  try {
    const init = await call("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: "toolstat", version: appVersion } });
    if (init.error) return { state: { kind: "error", detail: `Grok would not start: ${init.error.message ?? "error"}` }, version };
    version = typeof init.result?._meta?.agentVersion === "string" ? init.result._meta.agentVersion.match(/\d+\.\d+\.\d+/)?.[0] ?? null : null;
    const auth = await call("_x.ai/auth/check_subscription", {});
    if (auth.error) return { state: { kind: "error", detail: "Grok couldn't check your subscription." }, version };
    if (auth.result?.authenticated === false) {
      const via = routedVia(join(home ?? defaultHome("grok"), "config.toml"));
      return { state: via ? { kind: "no-limits", detail: `Grok here runs through ${via}, with no sign-in of its own, so there are no limits to read on this computer.` } : { kind: "signed-out", detail: "Grok has no sign-in on this computer." }, version };
    }
    const b = await call("_x.ai/billing", {});
    if (b.error) return { state: { kind: "error", detail: `Grok limits unavailable: ${b.error.message ?? "error"}` }, version };
    return { state: normalizeGrokBilling(b.result), version };
  } catch (e) {
    return { state: failedState(p, e), version };
  } finally {
    await p.stop();
  }
}
