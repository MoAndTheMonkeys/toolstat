// Kimi Code limits through the installed CLI's own local server: `kimi web --no-open` prints a bearer token
// and answers `GET /api/v1/oauth/usage`, which the CLI fills from its own sign-in. Only that one request is
// made; no session starts, so no chat message and no model call. Probed live on Kimi Code 2.3.2.
import { createServer } from "node:net";
import type { LimitState, LimitWindow } from "@shared/types";
import { endMessage, failedState, spawnJson, toolEnv } from "./proc";

const LABEL: Record<string, { label: string; mins: number | null }> = {
  limit5h: { label: "Session (5 hours)", mins: 300 },
  limit7d: { label: "Weekly", mins: 10080 },
  limitMonthTotal: { label: "Monthly", mins: null },
  limitMonthCode: { label: "Monthly, code", mins: null },
};

const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Map the `data` of Kimi's usage reply. Only windows with a numeric ratio are drawn. */
export function normalizeKimiUsage(body: unknown): LimitState {
  const b = body as any;
  if (!b || typeof b !== "object" || !b.data || typeof b.data !== "object") return { kind: "unrecognised", detail: "Kimi Code answered without a usage section." };
  if (b.data.kind !== "ok") {
    const kind = String(b.data.kind ?? "unknown");
    // Kimi Code 2.4.1 signed out: kind "error", "No token for "kimi-code". Run /login to authenticate."
    if (/auth|login/i.test(kind) || /no token|\/login/i.test(String(b.data.message ?? ""))) return { kind: "signed-out", detail: "Kimi Code has no sign-in on this computer." };
    if (kind === "error") return { kind: "error", detail: "Kimi Code couldn't read its plan usage." };
    return { kind: "no-limits", detail: `Kimi Code reported no plan usage (${kind}).` };
  }
  const usages = b.data.quota?.usages;
  if (!usages || typeof usages !== "object") return { kind: "no-limits", detail: "Kimi Code reported no limit windows for this account." };
  const windows: LimitWindow[] = [];
  for (const [key, w] of Object.entries<any>(usages)) {
    if (!w || typeof w !== "object" || !fin(w.usedRatio)) continue;
    const reset = typeof w.resetAt === "string" ? Date.parse(w.resetAt) : NaN;
    const known = LABEL[key];
    windows.push({ id: `kimi:${key}`, label: known?.label ?? key, usedPercent: Math.max(0, Math.min(100, w.usedRatio * 100)), resetsAt: Number.isFinite(reset) ? reset : null, windowMins: known?.mins ?? null });
  }
  if (!windows.length) return { kind: "no-limits", detail: "Kimi Code reported no limit windows for this account." };
  return { kind: "rows", windows };
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => { const a = s.address(); s.close(() => (a && typeof a === "object" ? resolve(a.port) : reject(new Error("no port")))); });
  });
}

export async function readKimiLimits(toolPath: string, cwd: string, timeoutMs = 30_000, signal?: AbortSignal, home?: string): Promise<{ state: LimitState; version: string | null }> {
  const port = await freePort();
  const p = spawnJson(toolPath, ["web", "--no-open", "--port", String(port)], { cwd, env: toolEnv("kimi", toolPath, home), signal, name: "Kimi Code" });
  let out = "";
  let version: string | null = null;
  try {
    const ready = await new Promise<{ base: string; token: string }>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`Kimi Code didn't start its local server within ${Math.round(timeoutMs / 1000)} seconds.`)), timeoutMs);
      const onData = (d: string) => {
        out += d;
        version ??= out.match(/server ready\s+(\d+\.\d+\.\d+[\w.-]*)/)?.[1] ?? null;
        // Pipes split output anywhere: the token counts only once its line has ended.
        const m = out.match(/(http:\/\/127\.0\.0\.1:\d+)\/#token=([\w-]+)\r?\n/);
        if (m) { clearTimeout(t); resolve({ base: m[1], token: m[2] }); }
      };
      p.child.stdout!.on("data", onData);
      p.child.stderr!.on("data", onData);
      p.child.once("error", (e: NodeJS.ErrnoException) => { clearTimeout(t); reject(new Error(endMessage("Kimi Code", { kind: "spawn", reason: e.code ?? "unknown error" }, "its usage"))); });
      p.child.once("exit", (code) => { clearTimeout(t); reject(new Error(`Kimi Code exited with status ${code ?? 0} before starting its local server.`)); });
    });
    const r = await fetch(`${ready.base}/api/v1/oauth/usage`, { redirect: "error", headers: { Authorization: `Bearer ${ready.token}` }, signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]) });
    if (r.status === 401 || r.status === 403) return { state: { kind: "signed-out", detail: "Kimi Code has no sign-in on this computer." }, version };
    if (r.status !== 200) return { state: { kind: "error", detail: `Kimi Code answered ${r.status} for its usage.` }, version };
    return { state: normalizeKimiUsage(await r.json().catch(() => null)), version };
  } catch (e) {
    return { state: failedState(p, e), version };
  } finally {
    await p.stop();
  }
}
