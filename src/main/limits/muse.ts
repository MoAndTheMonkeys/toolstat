// Muse Code limits, asked of the installed Muse itself: `muse usage --json` (Muse 1.4.13 and later) reads the account's
// allowance afresh, with no chat message and no model call. Toolstat reads no other app's copy of these readings.
import type { LimitFreshness, LimitState, LimitWindow } from "@shared/types";
import { spawnJson, toolEnv, UNSUPPORTED } from "./proc";

const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export async function readMuseLimits(toolPath: string, cwd: string, timeoutMs = 30_000, signal?: AbortSignal): Promise<{ state: LimitState; freshness?: LimitFreshness }> {
  const p = spawnJson(toolPath, ["usage", "--json"], { cwd, env: toolEnv("muse", toolPath), signal, name: "Muse Code" });
  try {
    const m = await p.next((x) => !!x && typeof x === "object" && "schemaVersion" in x, timeoutMs, "its usage");
    if (m.schemaVersion !== 1) return { state: { kind: "error", detail: "Muse answered its usage in a version Toolstat doesn't know yet." } };
    if (m.allowance == null) return { state: { kind: "no-limits", detail: `Muse's service has no limit reading for this account right now.${typeof m.hint === "string" && m.hint ? ` Muse says: ${m.hint}.` : ""}`, transient: true } };
    return museState(m.allowance);
  } catch (e) {
    return { state: UNSUPPORTED.test(p.stderr()) ? { kind: "old-version", detail: "This version of Muse can't report its limits." } : { kind: "error", detail: `Muse couldn't read your allowance: ${(e as Error).message}` } };
  } finally {
    await p.stop();
  }
}

const windowLabel = (mins: number | null) => (mins == null ? "Session" : mins === 300 ? "Session (5 hours)" : mins % 60 === 0 ? `${mins / 60}-hour window` : `${mins}-minute window`);

/**
 * An allowance from `muse usage --json`, by the names in Muse 1.4.13, which gives the short window no length. Muse's
 * percentages are Meta's, verbatim, and may exceed 100; the bar caps at 100.
 */
export function museState({ asOfMs, window: w, weekly: k }: any): { state: LimitState; freshness?: LimitFreshness } {
  if (![asOfMs, w?.usedPercent, w?.resetsAtMs, k?.usedPercent, k?.resetsAtMs].every(fin)) return { state: { kind: "unrecognised", detail: "Muse answered with an allowance this version of Toolstat can't read yet." } };
  const mins = fin(w.windowDurationMins) ? w.windowDurationMins : null;
  const row = (id: string, label: string, from: { usedPercent: number; resetsAtMs: number }, windowMins: number | null): LimitWindow => ({ id, label, usedPercent: Math.max(0, Math.min(100, from.usedPercent)), resetsAt: from.resetsAtMs, windowMins });
  return { state: { kind: "rows", windows: [row("muse:window", windowLabel(mins), w, mins), row("muse:weekly", "Weekly", k, 10080)] }, freshness: { kind: "reported", asOf: asOfMs } };
}
