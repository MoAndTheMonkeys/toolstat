import { signIns } from "./sign-ins";
import { mkdtempSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { normalizeAgyUsage, readAntigravityLimits } from "../src/main/limits/antigravity";
import { limitSources, normalizeHubAntigravity, type HubEntry } from "../src/main/limits/hub";
import { limitLines } from "../src/shared/limit-rows";
import { LIMIT_TOOLS, sourceTool, type AppSnapshot, type LimitSourceId, type LimitState, type ToolLimitStatus } from "../src/shared/types";

const fake = join(resolve(__dirname, "fakes"), process.platform === "win32" ? "agy.cmd" : "agy");
let dirs: string[] = [];
afterEach(async () => { for (const d of dirs) await rm(d, { recursive: true, force: true, maxRetries: 5 }); dirs = []; delete process.env.FAKE_MODE; delete process.env.FAKE_LOG; });

function withFake(mode: string) {
  const d = mkdtempSync(join(tmpdir(), "toolstat-agy-"));
  dirs.push(d);
  process.env.FAKE_MODE = mode;
  process.env.FAKE_LOG = join(d, "log.txt");
  return { cwd: d, args: () => readFileSync(join(d, "log.txt"), "utf8").split("\n").filter((l) => l.startsWith("ARGS ")).map((l) => JSON.parse(l.slice(5))) };
}
const rows = (s: LimitState) => (s.kind === "rows" ? s.windows.map((w) => [w.id, w.label, Math.round(w.usedPercent!), w.resetsAt, w.windowMins]) : s);

describe("Antigravity limits through the agy CLI (fake agy)", () => {
  it("reads each group's weekly and 5-hour quota from one `agy usage --json` run", async () => {
    const f = withFake("rows");
    const r = await readAntigravityLimits(fake, f.cwd, 10_000);
    expect(rows(r)).toEqual([
      ["ag:gemini-weekly", "Weekly, Gemini Models", 25, Date.parse("2026-12-13T12:00:00Z"), 10080],
      ["ag:gemini-5h", "Session (5 hours), Gemini Models", 0, Date.parse("2026-12-07T17:00:00Z"), 300],
      ["ag:3p-weekly", "Weekly, Claude and GPT models", 0, null, 10080],
      ["ag:3p-5h", "Session (5 hours), Claude and GPT models", 60, null, 300],
    ]);
    expect(f.args()).toEqual([["usage", "--json"]]);
  });

  it("gives the hub route's rows for the same quota, so both routes share window ids and labels", () => {
    const viaAgy = normalizeAgyUsage({ status: "SUCCESS", command: { name: "usage", data: { groups: [{ name: "Gemini Models", buckets: [{ id: "gemini-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.5, reset_time: "2026-11-13T15:00:00Z" }] }] } } });
    const viaHub = normalizeHubAntigravity({ groups: [{ displayName: "Gemini Models", buckets: [{ bucketId: "gemini-weekly", displayName: "Weekly Limit Remaining", window: "weekly", remainingFraction: 0.5, resetTime: "2026-11-13T15:00:00Z" }] }] });
    expect(viaAgy).toEqual(viaHub);
    expect(viaAgy.kind).toBe("rows");
  });
  it("treats the start of 1970 as no reset for a hub bucket too", () => {
    const state = normalizeHubAntigravity({ groups: [{ buckets: [{ bucketId: "trial", remainingFraction: 1, resetTime: "1970-01-01T00:00:00Z" }] }] });
    expect(state).toMatchObject({ kind: "rows", windows: [{ usedPercent: 0, resetsAt: null }] });
  });

  it("reads the reply whole, however it is framed: the answer counts once agy has ended", async () => {
    const f = withFake("no-newline");
    expect((await readAntigravityLimits(fake, f.cwd, 10_000)).kind).toBe("rows");
  });

  it("says signed out when agy asks for a sign-in", async () => {
    const f = withFake("signed-out");
    expect((await readAntigravityLimits(fake, f.cwd, 10_000))).toEqual({ kind: "signed-out", detail: "Antigravity has no sign-in on this computer." });
  });

  it("asks for an update when agy is too old to report usage", async () => {
    const f = withFake("old");
    expect((await readAntigravityLimits(fake, f.cwd, 10_000))).toEqual({ kind: "old-version", detail: "This version of agy can't report its limits." });
  });

  it("reports no limits for a reply without quota groups, and an unexpected reply as unrecognised", async () => {
    expect((await readAntigravityLimits(fake, withFake("empty").cwd, 10_000)).kind).toBe("no-limits");
    expect((await readAntigravityLimits(fake, withFake("failed").cwd, 10_000)).kind).toBe("unrecognised");
    expect(normalizeAgyUsage(null).kind).toBe("unrecognised");
    expect(normalizeAgyUsage({ status: "SUCCESS", command: { name: "models", data: {} } }).kind).toBe("unrecognised");
  });

  it("stops an agy that never answers and says so", async () => {
    const f = withFake("hang");
    const t0 = Date.now();
    expect((await readAntigravityLimits(fake, f.cwd, 1_000))).toEqual({ kind: "error", detail: "Antigravity didn't send its usage within 1 second." });
    expect(Date.now() - t0).toBeLessThan(8_000);
  });

  it("ends at once when the check is cancelled, and settles when agy can't be started", async () => {
    const f = withFake("hang");
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 300);
    const t0 = Date.now();
    expect(await readAntigravityLimits(fake, f.cwd, 20_000, ac.signal)).toEqual({ kind: "error", detail: "The check was cancelled before Antigravity sent its usage." });
    expect(Date.now() - t0).toBeLessThan(8_000);
    expect((await readAntigravityLimits(join(f.cwd, "no-agy-here"), f.cwd, 5_000)).kind).toBe("error");
  });
});

describe("the Antigravity line on this computer", () => {
  const st = (source: LimitSourceId, state: LimitState | null): ToolLimitStatus => ({ tool: sourceTool(source), source, checking: false, nextCheckAt: null, consecutiveFailures: 0,
    lastAttempt: state && { tool: sourceTool(source), state, observedAt: 0, toolVersion: null }, lastGood: state?.kind === "rows" ? { tool: sourceTool(source), state, observedAt: 0, toolVersion: null } : null });
  const quota: LimitState = { kind: "rows", windows: [{ id: "ag:gemini-weekly", label: "Weekly, Gemini Models", usedPercent: 25, resetsAt: null, windowMins: 10080 }] };
  const snap = (state: LimitState | null, accounts: { source: LimitSourceId; tool: string; name: string }[] = []) => ({
    toolAccounts: signIns(), settings: { hiddenLimits: [] }, hub: { url: null, keyLast4: null, checkedAt: null, error: null, accounts },
    limits: { antigravity: st("antigravity", state), ...Object.fromEntries(accounts.map((a) => [a.source, st(a.source, quota)])) },
  }) as unknown as AppSnapshot;

  it("is drawn once agy answers, signed in or not, and never for a computer without agy", () => {
    expect(limitLines(snap(quota), "antigravity")).toEqual([{ source: "antigravity", tool: "antigravity" }]);
    expect(limitLines(snap({ kind: "signed-out", detail: "x" }), "antigravity")).toEqual([{ source: "antigravity", tool: "antigravity" }]);
    expect(limitLines(snap({ kind: "not-found" }), "antigravity")).toEqual([]);
    expect(limitLines(snap(null), "antigravity")).toEqual([]);
  });

  it("is drawn from its saved reading after a restart, before the first new check ends", () => {
    const saved = snap(quota);
    saved.limits.antigravity.lastAttempt = null;
    expect(limitLines(saved, "antigravity")).toEqual([{ source: "antigravity", tool: "antigravity" }]);
  });

  it("is read only while the hub lists no Antigravity account", () => {
    const hub = (tool: HubEntry["tool"]): HubEntry => ({ source: `hub:${tool}:x`, tool, name: "x", authIndex: "x" });
    const local = [...LIMIT_TOOLS, "claude@/h/.claude-second" as const];
    expect(limitSources(local, [hub("codex")])).toEqual([...local, "hub:codex:x"]);
    expect(limitSources(LIMIT_TOOLS, [hub("antigravity")])).toEqual(["claude", "codex", "muse", "grok", "kimi", "hub:antigravity:x"]);
  });

  it("asks no source turned off as a whole", () => {
    expect(limitSources(["claude", "codex"], [], ["codex/*", "claude/session:0"])).toEqual(["claude"]);
  });
});
