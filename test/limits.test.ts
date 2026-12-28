import { mkdtempSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CLAUDE_ARGS, CLAUDE_FRESHNESS, readClaudeLimits } from "../src/main/limits/claude";
import { normalizeCodexLimits, readCodexLimits } from "../src/main/limits/codex";
import { readMuseLimits } from "../src/main/limits/muse";
import { Poller } from "../src/main/limits/poller";
import { readAtText } from "../src/shared/limit-freshness";
import { fmtClock } from "../src/shared/query";
import type { LimitSourceId, LimitState, ToolId } from "../src/shared/types";
import { allGone } from "./processes";

const FAKES = resolve(__dirname, "fakes");
// npm installs these tools as .cmd shims on Windows, so the fakes are started the same way there.
const fake = (name: string) => join(FAKES, process.platform === "win32" ? `${name}.cmd` : name);
let dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "toolstat-lim-")); dirs.push(d); return d; };
afterEach(async () => { for (const d of dirs) await rm(d, { recursive: true, force: true, maxRetries: 5 }); dirs = []; delete process.env.FAKE_MODE; delete process.env.FAKE_LOG; delete process.env.CLAUDECODE; delete process.env.ANTHROPIC_API_KEY_TEST_MARKER; });

function withFake(mode: string) {
  const d = tmp();
  process.env.FAKE_MODE = mode;
  process.env.FAKE_LOG = join(d, "log.txt");
  return { cwd: d, log: () => readFileSync(join(d, "log.txt"), "utf8") };
}

describe("Claude adapter (fake CLI)", () => {
  it("uses the recorded launch, clears session variables, and reads the rows", async () => {
    const f = withFake("rows");
    process.env.CLAUDECODE = "1"; // as inherited from a parent agent session
    process.env.ANTHROPIC_API_KEY_TEST_MARKER = "kept"; // stands in for authentication variables, which pass through
    const r = await readClaudeLimits(fake("claude"), f.cwd);
    expect(r.state.kind).toBe("rows");
    const w = (r.state as Extract<LimitState, { kind: "rows" }>).windows;
    expect(w.map((x) => [x.label, x.usedPercent])).toEqual([["Session (5 hours)", 20], ["Weekly, all models", 80], ["Weekly, Fable", 40]]);
    expect(w[0].resetsAt).toBe(Date.parse("2026-10-19T05:00:00.123Z"));
    expect(w[1].resetsAt).toBeNull(); // not reported stays absent
    const log = f.log();
    // The recorded launch, written out literally, not taken from the code under test.
    expect(log).toContain("ARGS " + JSON.stringify([
      "--output-format", "stream-json", "--verbose", "--input-format", "stream-json", "--max-turns=1",
      "--strict-mcp-config", "--no-session-persistence", "--settings",
      '{"disableAllHooks":true,"remoteControlAtStartup":false,"autoUploadSessions":false,"agentPushNotifEnabled":false,"inputNeededNotifEnabled":false}',
    ]));
    expect(CLAUDE_ARGS).not.toContain("--setting-sources");
    expect(log).toContain("ENV CLAUDECODE= MCP=false IDE=0 SKIP=1 AUTH=kept");
    const sent = log.split("\n").filter((l) => l.startsWith("IN ")).map((l) => JSON.parse(l.slice(3)));
    // Two control requests and never a user message, so no chat turn can start.
    expect(sent.map((m) => [m.type, m.request?.subtype])).toEqual([["control_request", "initialize"], ["control_request", "get_usage"]]);
  });

  it("does not ask for usage when signed out, and names a version without the usage request", async () => {
    const f = withFake("signed-out");
    expect((await readClaudeLimits(fake("claude"), f.cwd)).state.kind).toBe("signed-out");
    expect(f.log()).not.toContain("get_usage");
    const g = withFake("old");
    expect((await readClaudeLimits(fake("claude"), g.cwd)).state.kind).toBe("old-version");
  });

  it("maps documented empty states and unexpected shapes without inventing numbers", async () => {
    for (const [mode, kind] of [["null-limits", "no-limits"], ["console-key", "no-limits"], ["empty", "no-limits"], ["garbled", "unrecognised"]] as const) {
      const f = withFake(mode);
      expect((await readClaudeLimits(fake("claude"), f.cwd)).state.kind).toBe(kind);
    }
    // An unreadable reply leaves its field names, not values.
    expect((await readClaudeLimits(fake("claude"), withFake("garbled").cwd)).fields).toEqual(["limits"]);
  });

  it("reads the named windows Claude Code 2.1.308 sends instead of limit rows", async () => {
    const r = await readClaudeLimits(fake("claude"), withFake("named").cwd);
    const w = (r.state as Extract<LimitState, { kind: "rows" }>).windows;
    expect(w.map((x) => [x.id, x.label, x.usedPercent, x.windowMins])).toEqual([
      ["session:0", "Session (5 hours)", 10, 300], ["weekly_all:1", "Weekly, all models", 30, 10080], ["weekly_scoped:Fable", "Weekly, Fable", 20, 10080],
      ["spend:made_up_cap", "Spend limit", 100, null], ["credits", "Usage credits", null, null],
    ]); // a codename with no dollar cap (made_up_window) is not guessed at
    expect(w.map((x) => x.note ?? null).slice(3)).toEqual(["$50.00 of $50.00 used", "Off · $12.34 used"]);
    expect(w[3].resetsAt).toBe(Date.parse("2026-11-05T08:00:00Z"));
    expect(w[0].resetsAt).toBe(Date.parse("2026-10-22T12:00:00.123Z"));
    expect((await readClaudeLimits(fake("claude"), withFake("named-empty").cwd)).state.kind).toBe("error"); // subscriber, nothing named
  });

  it("for a subscriber, missing limit rows (as seen offline) are a failed reading, not 'no limits'", async () => {
    const f = withFake("offline");
    const r = await readClaudeLimits(fake("claude"), f.cwd);
    expect(r.state).toMatchObject({ kind: "error" });
    expect((r.state as { detail: string }).detail).toMatch(/couldn't fetch/);
  });

  it("cancellation stops the child at once", async () => {
    const f = withFake("hang");
    const ac = new AbortController();
    const t0 = Date.now();
    setTimeout(() => ac.abort(), 300);
    const r = await readClaudeLimits(fake("claude"), f.cwd, 30_000, ac.signal);
    expect(r.state.kind).toBe("error");
    expect(Date.now() - t0).toBeLessThan(3000);
  });

  it("times out a CLI that never answers", async () => {
    const f = withFake("hang");
    const t0 = Date.now();
    const r = await readClaudeLimits(fake("claude"), f.cwd, 1500);
    expect(r.state.kind).toBe("error");
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it("waits until a child that ignores SIGTERM is gone", async () => {
    const f = withFake("ignore-term");
    const r = await readClaudeLimits(fake("claude"), f.cwd);
    expect(r.state.kind).toBe("rows");
    const pid = Number(f.log().match(/PID (\d+)/)![1]);
    await allGone([pid]);
  });

  it("reports a missing executable as an error, not a crash", async () => {
    const r = await readClaudeLimits("/nonexistent/claude", tmp(), 3000);
    expect(r.state.kind).toBe("error");
  });
});

describe("failed checks read as plain sentences", () => {
  const detail = (r: { state: LimitState }) => (r.state as { detail: string }).detail;
  it("an early exit keeps its status", async () => {
    const f = withFake("exit3");
    expect(detail(await readClaudeLimits(fake("claude"), f.cwd, 5000))).toBe("Claude Code exited with status 3 before sending its startup reply.");
    const g = withFake("exit3");
    expect(detail(await readCodexLimits(fake("codex"), g.cwd, "0.1.0", 5000))).toBe("Codex exited with status 3 before sending its reply to initialize.");
  });
  // Windows has no POSIX signals: a killed process there ends with a status.
  it.skipIf(process.platform === "win32")("a signal is named", async () => {
    const f = withFake("signal");
    expect(detail(await readClaudeLimits(fake("claude"), f.cwd, 5000))).toBe("Claude Code was stopped by SIGTERM before sending its startup reply.");
  });
  it("a timeout says what didn't arrive and how long Toolstat waited", async () => {
    const f = withFake("hang");
    expect(detail(await readClaudeLimits(fake("claude"), f.cwd, 1000))).toBe("Claude Code didn't send its startup reply within 1 second.");
  });
  it("our own cancellation is not reported as the tool failing", async () => {
    const f = withFake("hang");
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 300);
    expect(detail(await readClaudeLimits(fake("claude"), f.cwd, 30_000, ac.signal))).toBe("The check was cancelled before Claude Code sent its startup reply.");
  });
  it("a missing executable names the system reason", async () => {
    expect(detail(await readClaudeLimits("/nonexistent/claude", tmp(), 3000))).toBe("Claude Code couldn't be started (ENOENT).");
  });
});

describe("Codex adapter (fake app-server)", () => {
  it("an unrecognised account reply never asks the person to sign in again", async () => {
    const f = withFake("unknown-account");
    const r = await readCodexLimits(fake("codex"), f.cwd, "0.1.0");
    expect(r.state.kind).toBe("unrecognised");
    expect(f.log()).not.toContain("rateLimits");
  });
  it("keeps the main Codex window when the optional list of limits is empty", () => {
    const rateLimits = { primary: { usedPercent: 37, windowDurationMins: 300 } };
    expect(normalizeCodexLimits({ rateLimits, rateLimitsByLimitId: {} })).toEqual(normalizeCodexLimits({ rateLimits }));
  });
  it("marks only the main weekly window as shared with Skydive, and only on the plans that share it", () => {
    const marked = (planType?: string) => {
      const s = (limitId: string, limitName: string | null) => ({ limitId, limitName, planType, primary: { usedPercent: 10, windowDurationMins: 300 }, secondary: { usedPercent: 20, windowDurationMins: 10080 } });
      const r = normalizeCodexLimits({ rateLimitsByLimitId: { codex: s("codex", null), other: s("other", "Another model") } });
      return r.kind === "rows" ? r.windows.filter((w) => w.skydive).map((w) => w.id) : r.kind;
    };
    for (const plan of ["prolite", "pro", "promax", "self_serve_business_prolite"]) expect(marked(plan), plan).toEqual(["codex:secondary"]);
    // Codex calls Enterprise "business". Plus and Business Standard had a free hour apart from this limit, until 2 January 2027.
    for (const plan of ["plus", "team", "business", "enterprise", "free", "unknown", undefined]) expect(marked(plan), plan).toEqual([]);
  });
  it("sends only read methods and keeps an absent window absent", async () => {
    const f = withFake("rows");
    const r = await readCodexLimits(fake("codex"), f.cwd, "0.1.0");
    expect(r.state).toMatchObject({ kind: "rows" });
    const w = (r.state as Extract<LimitState, { kind: "rows" }>).windows;
    expect(w).toEqual([{ id: "codex:primary", label: "Weekly", usedPercent: 50, resetsAt: 1793000000000, windowMins: 10080, skydive: true }]);
    expect(r.version).toBe("0.163.0");
    const methods = f.log().split("\n").filter((l) => l.startsWith("METHOD ")).map((l) => l.slice(7));
    expect(methods).toEqual(["initialize", "initialized", "account/read", "account/rateLimits/read"]);
    expect(f.log()).toContain('ARGS ["app-server"]');
    expect(r.account).toBeUndefined();
  });
  it("names the signed-in account by a private fingerprint, never its email", async () => {
    withFake("rows");
    const r = await readCodexLimits(fake("codex"), tmp(), "0.1.0", 30_000, undefined, Buffer.alloc(32, 7));
    expect(r.account).toMatch(/^[0-9a-f]{16}$/);
    expect(JSON.stringify(r)).not.toContain("x@y.z");
  });
  it("reports signed out without asking for limits", async () => {
    const f = withFake("signed-out");
    const r = await readCodexLimits(fake("codex"), f.cwd, "0.1.0");
    expect(r.state.kind).toBe("signed-out");
    expect(f.log()).not.toContain("rateLimits");
  });
  it("reports a server error as an error state", async () => {
    const f = withFake("error");
    const r = await readCodexLimits(fake("codex"), f.cwd, "0.1.0", 30_000, undefined, Buffer.alloc(32, 7));
    expect(r.state.kind).toBe("error");
    expect(r.account).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe("Poller", () => {
  const rows: LimitState = { kind: "rows", windows: [] };
  const settle = () => new Promise((r) => setTimeout(r, 20));
  /** The window in focus from the start, so every line keeps the chosen interval; test/limit-schedule.test.ts covers the rest. */
  const looking = (p: Poller) => { p["desk"].focused = true; };

  function make(results: Partial<Record<ToolId, LimitState[]>>, opts: { interval?: number } = {}) {
    let now = 1_000_000;
    const calls: LimitSourceId[] = [];
    let release: (() => void) | null = null;
    let gate = false;
    const p = new Poller({
      tools: ["claude", "codex"],
      intervalMin: () => opts.interval ?? 5,
      now: () => now,
      onChange: () => {},
      read: async (t, signal) => {
        calls.push(t);
        if (gate) await new Promise<void>((r) => { release = r; signal.addEventListener("abort", () => r()); });
        const list = results[t as ToolId] ?? [rows];
        return { state: list.length > 1 ? list.shift()! : list[0], version: "1" };
      },
    });
    looking(p);
    return { p, calls, advance: (ms: number) => (now += ms), hold: () => (gate = true), release: () => { gate = false; release?.(); } };
  }

  it("checks each tool once at start and again after the interval", async () => {
    const m = make({});
    m.p.tick(); await settle();
    expect(m.calls).toEqual(["claude", "codex"]);
    m.advance(4 * 60e3); m.p.tick(); await settle();
    expect(m.calls).toHaveLength(2);
    m.advance(60e3); m.p.tick(); await settle();
    expect(m.calls).toHaveLength(4);
  });

  it("keeps one check in flight per tool and makes manual refresh share the limiter", async () => {
    const m = make({});
    m.hold();
    m.p.tick();
    expect(m.p.refresh("claude").claude).toMatchObject({ started: false });
    m.release(); await settle(); m.release(); await settle();
    expect(m.calls.filter((t) => t === "claude")).toHaveLength(1);
    // A manual refresh within a minute of the last check is declined with a wait time.
    m.advance(30e3);
    const r = m.p.refresh("claude").claude;
    expect(r.started).toBe(false);
    expect(r.retryInMs).toBe(30e3);
    m.advance(31e3);
    expect(m.p.refresh("claude").claude.started).toBe(true);
  });

  it("a 'not found' check doesn't hold back the next manual refresh: a tool installed after launch is read at once", async () => {
    const m = make({ claude: [{ kind: "not-found" }, rows] });
    m.p.tick(); await settle();
    expect(m.p.snapshot().claude.lastAttempt?.state.kind).toBe("not-found");
    m.advance(5e3);
    expect(m.p.refresh("claude").claude.started).toBe(true);
    await settle();
    expect(m.p.snapshot().claude.lastGood?.state.kind).toBe("rows");
    // Once the tool has really been called, the limit applies again.
    m.advance(5e3);
    expect(m.p.refresh("claude").claude.started).toBe(false);
  });

  it("keeps the last good reading through failures and slows retries", async () => {
    const err: LimitState = { kind: "error", detail: "offline" };
    const m = make({ claude: [rows, err, err, err] });
    m.p.tick(); await settle();
    const good = m.p.snapshot().claude.lastGood;
    expect(good?.state.kind).toBe("rows");
    for (const wait of [5, 5, 10]) { m.advance(wait * 60e3); m.p.tick(); await settle(); }
    const s = m.p.snapshot().claude;
    expect(s.consecutiveFailures).toBe(3);
    expect(s.lastGood).toEqual(good);
    expect(s.lastAttempt?.state.kind).toBe("error");
    expect(s.nextCheckAt! - s.lastAttempt!.observedAt).toBe(20 * 60e3);
  });

  it("a timed-out check stays in flight until its read has ended, so checks never overlap", async () => {
    let active = 0, maxActive = 0;
    let now = 0;
    const p = new Poller({
      tools: ["claude"], intervalMin: () => 5, now: () => now, onChange: () => {}, hardTimeoutMs: 50, minGapMs: 0,
      read: (_t, signal) => new Promise((resolve) => {
        active++; maxActive = Math.max(maxActive, active);
        // Ends 100 ms after cancellation, like a child process shutting down.
        signal.addEventListener("abort", () => setTimeout(() => { active--; resolve({ state: { kind: "error", detail: "x" }, version: null }); }, 100));
      }),
    });
    p.start("claude", false);
    await new Promise((r) => setTimeout(r, 80)); // past the timeout, before the read ends
    expect(p.snapshot().claude.checking).toBe(true);
    expect(p.refresh("claude").claude.started).toBe(false);
    await new Promise((r) => setTimeout(r, 120));
    expect(p.snapshot().claude.checking).toBe(false);
    expect(p.snapshot().claude.lastAttempt?.state).toMatchObject({ kind: "error", detail: "The check took too long and was stopped." });
    expect(maxActive).toBe(1);
    now += 1;
  });

  it("stop cancels running checks and waits for them", async () => {
    let ended = false;
    const p = new Poller({
      tools: ["claude"], intervalMin: () => 5, onChange: () => {},
      read: (_t, signal) => new Promise((resolve) => {
        const end = () => setTimeout(() => { ended = true; resolve({ state: { kind: "error", detail: "x" }, version: null }); }, 50);
        if (signal.aborted) end(); else signal.addEventListener("abort", end);
      }),
    });
    const timers = () => process.getActiveResourcesInfo().filter((r) => r === "Timeout").length, before = timers();
    p.start("claude", false);
    await p.stop();
    expect(ended).toBe(true);
    expect(timers()).toBe(before);
    expect(p.refresh("claude").claude.started).toBe(false);
  });

  it("after an answer with no limits the next automatic check waits an hour; rows keep the interval and a failure its backoff", async () => {
    const m = make({ claude: [{ kind: "no-limits", detail: "API key" }], codex: [{ kind: "error", detail: "offline" }, rows] });
    m.p.tick(); await settle();
    const s = m.p.snapshot();
    expect(s.claude.nextCheckAt! - s.claude.lastAttempt!.observedAt).toBe(60 * 60e3);
    expect(s.codex.nextCheckAt! - s.codex.lastAttempt!.observedAt).toBe(5 * 60e3);
    m.advance(5 * 60e3); m.p.tick(); await settle();
    expect(m.calls).toEqual(["claude", "codex", "codex"]);
    expect(m.p.snapshot().codex.nextCheckAt! - m.p.snapshot().codex.lastAttempt!.observedAt).toBe(5 * 60e3);
    m.advance(55 * 60e3); m.p.tick(); await settle();
    expect(m.calls.filter((t) => t === "claude")).toHaveLength(2);
  });

  it("a reader that throws becomes a failed reading, and the next check still runs", async () => {
    const m = make({ codex: [rows] });
    const read = m.p["o"].read;
    let first = true;
    m.p["o"].read = async (s: LimitSourceId, signal: AbortSignal) => { if (s === "claude" && first) { first = false; throw new Error("spawn EACCES"); } return read(s, signal); };
    m.p.tick(); await settle();
    const s = m.p.snapshot().claude;
    expect(s.lastAttempt?.state.kind).toBe("error");
    expect([s.checking, s.consecutiveFailures]).toEqual([false, 1]);
    m.advance(5 * 60e3); m.p.tick(); await settle();
    expect(m.p.snapshot().claude.lastAttempt?.state.kind).toBe("rows");
  });

  it("after stop, a check that ends late sends no update and starts nothing", async () => {
    let updates = 0, reads = 0;
    const p = new Poller({
      tools: ["claude", "codex"], intervalMin: () => 5, minGapMs: 0, onChange: () => { updates++; },
      read: (_t, signal) => new Promise((resolve) => {
        reads++;
        const end = () => setTimeout(() => resolve({ state: { kind: "rows", windows: [] }, version: null }), 30);
        if (signal.aborted) end(); else signal.addEventListener("abort", end);
      }),
    });
    p.start("claude", false);
    await p.stop();
    const after = updates;
    await new Promise((r) => setTimeout(r, 60));
    p.tick();
    expect([updates - after, reads]).toEqual([0, 1]);
    expect(p.snapshot().claude.lastAttempt).toBeNull();
  });

  it("run checks on its own timer until stop", async () => {
    let now = 0;
    const calls: LimitSourceId[] = [];
    const p = new Poller({ tools: ["claude"], intervalMin: () => 5, now: () => now, onChange: () => {}, read: async (s) => { calls.push(s); return { state: { kind: "rows", windows: [] }, version: null }; } });
    looking(p);
    p.run(10);
    await settle();
    expect(calls).toHaveLength(1);
    now += 5 * 60e3;
    await new Promise((r) => setTimeout(r, 40));
    expect(calls).toHaveLength(2);
    await p.stop();
    now += 5 * 60e3;
    await new Promise((r) => setTimeout(r, 40));
    expect(calls).toHaveLength(2);
  });

  it("a signed-out answer is not a failure", async () => {
    const m = make({ codex: [{ kind: "signed-out", detail: "x" }] });
    m.p.tick(); await settle();
    expect(m.p.snapshot().codex.consecutiveFailures).toBe(0);
  });

  it("applies a changed interval to the next check", async () => {
    let interval = 5;
    const m = make({});
    m.p["o"].intervalMin = () => interval;
    m.p.tick(); await settle();
    interval = 15; m.p.reschedule();
    m.advance(6 * 60e3); m.p.tick(); await settle();
    expect(m.calls).toHaveLength(2);
    m.advance(10 * 60e3); m.p.tick(); await settle();
    expect(m.calls).toHaveLength(4);
  });

  const session40: LimitState = { kind: "rows", windows: [{ id: "session:0", label: "Session (5 hours)", usedPercent: 40, resetsAt: null, windowMins: 300 }] };

  it("a successful read with unknown freshness records the read time only, never a data age", async () => {
    const m = make({ claude: [session40, structuredClone(session40)] });
    m.p.tick(); await settle();
    const a = m.p.snapshot().claude.lastGood!;
    expect(a.freshness).toEqual({ kind: "unknown" });
    expect(readAtText(a)).toBe(`Read from Claude Code at ${fmtClock(a.observedAt)}`);
    // A second successful read moves only the read time; the data age stays unknown, not reset to "now".
    m.advance(5 * 60e3); m.p.tick(); await settle();
    const b = m.p.snapshot().claude.lastGood!;
    expect(b.observedAt).toBe(a.observedAt + 5 * 60e3);
    expect(b.freshness).toEqual({ kind: "unknown" });
  });

  it("a failed read after unknown-freshness rows keeps the previous values, read time and freshness", async () => {
    const m = make({ claude: [session40, { kind: "error", detail: "Claude Code couldn't fetch your plan limits this time." }] });
    m.p.tick(); await settle();
    const before = m.p.snapshot().claude.lastGood!;
    m.advance(5 * 60e3); m.p.tick(); await settle();
    const s = m.p.snapshot().claude;
    expect(s.lastAttempt?.state.kind).toBe("error");
    expect(s.lastGood).toEqual(before);
    expect(s.lastGood!.state).toEqual(session40);
  });

  it("a reset sooner than the interval still pulls the next check forward after an interval change", async () => {
    const resets: LimitState = { kind: "rows", windows: [{ id: "w", label: "Weekly", usedPercent: 95, resetsAt: 1_000_000 + 2 * 60e3, windowMins: 10080 }] };
    const m = make({ claude: [resets] });
    m.p.tick(); await settle();
    m.p.reschedule();
    expect(m.p.snapshot().claude.nextCheckAt).toBe(1_000_000 + 2 * 60e3 + 2_000);
  });

  it("a reset sooner than the interval brings the next check forward to just after it", async () => {
    const resets: LimitState = { kind: "rows", windows: [{ id: "w", label: "Weekly", usedPercent: 95, resetsAt: 1_000_000 + 2 * 60e3, windowMins: 10080 }] };
    const m = make({ claude: [resets] });
    m.p.tick(); await settle();
    const next = m.p.snapshot().claude.nextCheckAt!;
    expect(next).toBeGreaterThanOrEqual(1_000_000 + 2 * 60e3);
    expect(next).toBeLessThanOrEqual(1_000_000 + 2 * 60e3 + 15e3);
  });

  it("Claude's adapter never claims a data time", () => {
    expect(CLAUDE_FRESHNESS).toEqual({ kind: "unknown" });
  });
});

describe("Muse limit check (fake muse usage --json)", () => {
  it("reads a complete Muse reply even when the last line has no newline", async () => {
    const f = withFake("cli-no-newline");
    expect((await readMuseLimits(fake("muse"), f.cwd, 3000)).state.kind).toBe("rows");
  });
  it("shows Muse's own reason when the account has no reading", async () => {
    const f = withFake("cli-empty");
    const r = await readMuseLimits(fake("muse"), f.cwd, 5000);
    expect(r.state).toEqual({ kind: "no-limits", transient: true, detail: "Muse's service has no limit reading for this account right now. Muse says: the server sent no usage data for this subscription; this can happen before your first use in a new window." });
    expect(f.log().trim()).toBe('ARGS ["usage","--json"]');
  });
  it("keeps the time of a cached Muse allowance distinct from today's check", () => {
    const asOf = new Date(2026, 11, 1, 8).getTime(), observedAt = asOf + 26 * 3600e3;
    const text = readAtText({ tool: "muse", observedAt, freshness: { kind: "reported", asOf }, state: { kind: "rows", windows: [] }, toolVersion: null });
    expect(text).toContain(fmtClock(asOf));
    expect(text).toContain("Dec 1");
    expect(text).toContain(fmtClock(observedAt));
  });
  it("a Muse without the usage command says to update it, and nothing else is asked", async () => {
    const f = withFake("old");
    expect((await readMuseLimits(fake("muse"), f.cwd, 5000)).state).toEqual({ kind: "old-version", detail: "This version of Muse can't report its limits." });
    expect(f.log().trim()).toBe('ARGS ["usage","--json"]');
  });
  it("shows the account's allowance as its two windows", async () => {
    withFake("cli-rows");
    const r = await readMuseLimits(fake("muse"), tmp(), 5000);
    const s = r.state as Extract<LimitState, { kind: "rows" }>;
    expect(s.windows.map((w) => [w.label, w.usedPercent, w.windowMins])).toEqual([["Session", 12, null], ["Weekly", 40, 10080]]);
    expect(r).toMatchObject({ freshness: { kind: "reported", asOf: 1792400000000 } });
  });
  it("shows a failed account read as an error", async () => {
    withFake("cli-fail");
    const r = await readMuseLimits(fake("muse"), tmp(), 5000);
    expect(r.state).toMatchObject({ kind: "error", detail: expect.stringMatching(/^Muse couldn't read your allowance/) });
  });
  it("says so when the allowance comes in a shape it can't read, instead of guessing", async () => {
    withFake("cli-odd");
    const r = await readMuseLimits(fake("muse"), tmp(), 5000);
    expect(r.state.kind).toBe("unrecognised");
  });
});

describe("hidden Limits rows setting", () => {
  it("keeps only short string keys from a saved or sent patch", async () => {
    const { cleanLookPatch } = await import("../src/shared/types");
    expect(cleanLookPatch({ hiddenLimits: ["claude/credits", 3 as unknown as string, "x".repeat(200)] }).hiddenLimits).toEqual(["claude/credits"]);
    expect(cleanLookPatch({ hiddenLimits: "claude/credits" as unknown as string[] }).hiddenLimits).toBeUndefined();
  });
});
