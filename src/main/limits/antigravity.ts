// Antigravity limits through Google's own CLI: `agy usage --json` prints the account's quota groups and exits.
// The CLI reads its own sign-in; Toolstat never reads the token and starts no chat, so no model is called.
// Probed live on agy 1.5.25.
import type { LimitState } from "@shared/types";
import { normalizeHubAntigravity } from "./hub";
import { endMessage, spawnJson, timeoutMessage, toolEnv } from "./proc";

/** agy's reply, mapped to the quota summary the hub route reads, so both routes share window ids and labels. */
export function normalizeAgyUsage(body: unknown): LimitState {
  const b = body as any;
  if (!b || typeof b !== "object" || b.status !== "SUCCESS" || b.command?.name !== "usage" || !b.command.data || typeof b.command.data !== "object") return { kind: "unrecognised", detail: "agy's usage reply had an unexpected shape." };
  const groups: unknown = b.command.data.groups;
  if (!Array.isArray(groups)) return { kind: "no-limits", detail: "Antigravity reported no quota for this account." };
  return normalizeHubAntigravity({
    groups: groups.map((g: any) => ({
      displayName: g?.name,
      // A window that has not started reports the first second of 1970 as its reset.
      buckets: (Array.isArray(g?.buckets) ? g.buckets : []).map((k: any) => ({ bucketId: k?.id, displayName: k?.name, window: k?.window, remainingFraction: k?.remaining_fraction, resetTime: Date.parse(k?.reset_time) > 0 ? k.reset_time : undefined })),
    })),
  });
}

/** One run of `agy usage --json`, read once it has ended: the reply is whatever line of its output is a usage reply. */
export async function readAntigravityLimits(toolPath: string, cwd: string, timeoutMs = 30_000, signal?: AbortSignal): Promise<LimitState> {
  const p = spawnJson(toolPath, ["usage", "--json"], { cwd, env: toolEnv("antigravity", toolPath), signal, name: "Antigravity" });
  let out = "", spawnFailed: string | null = null, timedOut = false;
  p.child.stdout!.on("data", (d: string) => { if (out.length < 1_000_000) out += d; });
  let finish!: () => void;
  const ended = new Promise<void>((resolve) => { finish = resolve; });
  p.child.once("close", finish);
  p.child.once("error", (e: NodeJS.ErrnoException) => { spawnFailed = e.code ?? e.message; finish(); });
  p.child.stdin!.end();
  // Stopping the tree ends the wait even when something agy started still holds its pipes open.
  const giveUp = () => void p.stop().then(finish);
  const timer = setTimeout(() => { timedOut = true; giveUp(); }, timeoutMs);
  if (signal?.aborted) giveUp(); else signal?.addEventListener("abort", giveUp, { once: true });
  try {
    await ended;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", giveUp);
    await p.stop();
  }
  const error = (detail: string): LimitState => ({ kind: "error", detail });
  if (signal?.aborted) return error(endMessage("Antigravity", { kind: "cancelled" }, "its usage"));
  if (timedOut) return error(timeoutMessage("Antigravity", "its usage", timeoutMs));
  if (spawnFailed) return error(endMessage("Antigravity", { kind: "spawn", reason: spawnFailed }, "its usage"));
  for (const line of out.split("\n").reverse()) {
    let reply: unknown;
    try { reply = JSON.parse(line); } catch { continue; }
    if (reply && typeof reply === "object" && "status" in reply) return normalizeAgyUsage(reply);
  }
  const said = p.stderr();
  if (/please sign in/i.test(said)) return { kind: "signed-out", detail: "Antigravity has no sign-in on this computer." };
  if (/unexpected argument "usage"/i.test(said)) return { kind: "old-version", detail: "This version of agy can't report its limits." };
  return error(endMessage("Antigravity", { kind: "status", code: p.child.exitCode ?? 0 }, "its usage"));
}
