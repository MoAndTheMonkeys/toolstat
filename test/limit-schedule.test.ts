import { describe, expect, it } from "vitest";
import { PERCENT_PENDING } from "../src/main/limits/grok";
import { dueAt, Poller, type Desk, type Line } from "../src/main/limits/poller";
import type { LimitSourceId, LimitState, LimitWindow } from "../src/shared/types";

const MIN = 60e3, T = 1_000_000_000;
const win = (w: Partial<LimitWindow> = {}): LimitWindow => ({ id: "w", label: "Weekly", usedPercent: 10, resetsAt: null, windowMins: 10080, ...w });
const rows = (...w: Partial<LimitWindow>[]): LimitState => ({ kind: "rows", windows: w.map(win) });
const none: LimitState = { kind: "no-limits", detail: "API key" }, error: LimitState = { kind: "error", detail: "offline" };
const waiting: LimitState = { kind: "no-limits", detail: "No reading yet.", transient: true };
const away: Desk = { focused: false, locked: false }, here: Desk = { focused: true, locked: false }, locked: Desk = { focused: false, locked: true };

describe("when a line is next checked", () => {
  const table: [string, Partial<Line>, Desk, number, number | null][] = [
    // what                                              facts                                     desk    interval  minutes after the last start
    ["window in focus", {}, here, 5, 5],
    ["window in focus, longer interval", {}, here, 30, 30],
    ["a limit of the tool at 80%", { high: true }, away, 5, 5],
    ["tool used here since", { used: true }, away, 5, 15],
    ["tool used here, interval above 15", { used: true }, away, 30, 30],
    ["idle tool", {}, away, 5, 60],
    ["idle tool, interval of an hour", {}, away, 60, 60],
    ["no limits, in focus", { last: none }, here, 5, 60],
    ["no limits, used", { last: none, used: true }, away, 5, 60],
    ["signed out, in focus", { last: { kind: "signed-out", detail: "x" } }, here, 5, 60],
    ["not installed, in focus", { last: { kind: "not-found" } }, here, 5, 60],
    ["no reading yet, not used", { last: waiting }, away, 5, 60],
    ["no reading yet, then used", { last: waiting, used: true }, away, 5, 1],
    ["first percentage pending, then used", { last: rows({ usedPercent: null, note: PERCENT_PENDING }), used: true }, away, 5, 1],
    ["a row without a percent for another reason, used", { last: rows({ usedPercent: null }), used: true }, away, 5, 15],
    ["reset before the hour", { last: rows({ resetsAt: T + 20 * MIN - 2000 }) }, away, 5, 20],
    ["reset after the hour", { last: rows({ resetsAt: T + 90 * MIN }) }, away, 5, 60],
    ["old window still answered just after its reset", { last: rows({ resetsAt: T - MIN }) }, away, 5, 5],
    ["old window still answered hours after its reset", { last: rows({ resetsAt: T - 90 * MIN }) }, away, 5, 60],
    ["reset ahead, last check failed", { last: error, failures: 1, windows: [win({ resetsAt: T + 3 * MIN - 2000 })] }, away, 5, 3],
    ["first failure, idle and away", { last: error, failures: 1 }, away, 5, 5],
    ["hub account, window away", { source: "hub:grok:a" }, away, 5, 5],
    ["hub account, screen locked", { source: "hub:grok:a" }, locked, 5, 5],
    ["hub account without limits", { source: "hub:grok:a", last: none }, away, 5, 5],
    ["screen locked", { used: true, high: true }, locked, 5, null],
    ["never checked, screen locked", { startedAt: null }, locked, 5, null],
    ["first failure, in focus", { last: error, failures: 1 }, here, 5, 5],
    ["third failure, in focus", { last: error, failures: 3 }, here, 5, 20],
    ["tenth failure, in focus", { last: error, failures: 10 }, here, 5, 60],
    ["third failure, used", { last: error, failures: 3, used: true }, away, 5, 20],
  ];
  it.each(table)("%s", (_what, facts, desk, interval, mins) => {
    const last = facts.last ?? rows({});
    expect(dueAt({ source: "grok", last, windows: last.kind === "rows" ? last.windows : [], failures: 0, startedAt: T, used: false, high: false, ...facts }, desk, interval, MIN)).toBe(mins === null ? null : T + mins * MIN);
  });
  it("a line never checked is due at once", () => {
    expect(dueAt({ source: "grok", last: undefined, windows: [], failures: 0, startedAt: null, used: false, high: false }, away, 5, MIN)).toBe(0);
  });
});

it("a clock set back a day neither stops the checks nor blocks a manual one", async () => {
  let now = T;
  const calls: string[] = [];
  const p = new Poller({ tools: ["grok"], intervalMin: () => 5, now: () => now, onChange: () => {}, read: async (s) => { calls.push(s); return { state: rows({}), version: null }; } });
  p.tick(); await new Promise((r) => setTimeout(r, 5));
  now -= 24 * 60 * MIN;
  p.reschedule(); await new Promise((r) => setTimeout(r, 5));
  expect(calls).toHaveLength(2);
  now += 2 * MIN;
  expect(p.refresh().grok).toEqual({ started: true });
});

describe("the poller through a day", () => {
  it("turning a row back on waits for its cancelled check to finish", async () => {
    let finish!: () => void, active = 0, most = 0, now = T;
    const p = new Poller({ tools: ["claude"], intervalMin: () => 5, now: () => now, onChange: () => {},
      read: async () => {
        most = Math.max(most, ++active);
        if (now === T) await new Promise<void>((r) => { finish = r; });
        active--;
        return { state: rows({}), version: null };
      } });
    p.tick();
    await Promise.resolve();
    now += MIN;
    p.setSources([]);
    p.setSources(["claude"]);
    await Promise.resolve();
    finish();
    await new Promise((r) => setTimeout(r, 10));
    expect(most).toBe(1);
    expect(p.snapshot().claude.lastGood?.state.kind).toBe("rows");
    await p.stop();
  });
  function make(tools: LimitSourceId[], state: (s: LimitSourceId) => LimitState = () => rows({})) {
    let now = T;
    const calls: LimitSourceId[] = [], saves: boolean[] = [];
    const p = new Poller({ tools, intervalMin: () => 5, now: () => now, onChange: (_l, save) => { saves.push(save); }, read: async (s) => { calls.push(s); return { state: state(s), version: null }; } });
    const settle = () => new Promise((r) => setTimeout(r, 5));
    return {
      p, saves, settle,
      /** The sources checked while `mins` pass, a tick a minute. */
      async pass(mins: number) { const from = calls.length; for (let i = 0; i < mins; i++) { now += MIN; p.tick(); await settle(); } return calls.slice(from); },
      async after(act: () => void) { const from = calls.length; act(); await settle(); return calls.slice(from); },
    };
  }

  it("away: an idle tool hourly, a used one after 15 minutes, a hub account at the interval; focus asks what is older than the interval", async () => {
    const m = make(["grok", "kimi", "hub:claude:a"]);
    expect(await m.after(() => m.p.tick())).toEqual(["grok", "kimi", "hub:claude:a"]);
    expect(await m.after(() => m.p.toolUsed("grok"))).toEqual([]);
    expect((await m.pass(14)).filter((s) => s !== "hub:claude:a")).toEqual([]);
    expect(await m.pass(1)).toEqual(["grok", "hub:claude:a"]);
    expect((await m.pass(4))).toEqual([]);
    expect(await m.after(() => m.p.look({ focused: true }))).toEqual(["kimi"]);
    expect(await m.pass(1)).toEqual(["grok", "hub:claude:a"]);
    expect(await m.after(() => m.p.look({ focused: false }))).toEqual([]);
    expect((await m.pass(58)).filter((s) => s === "kimi")).toEqual([]);
    expect(await m.pass(2)).toContain("kimi");
  });

  it("locked: no tool is asked, hub accounts are; unlocking into a focused window asks at once", async () => {
    const m = make(["grok", "hub:claude:a"]);
    await m.after(() => m.p.tick());
    await m.after(() => m.p.look({ locked: true }));
    m.p.toolUsed("grok");
    expect(m.p.snapshot().grok.nextCheckAt).toBeNull();
    expect(new Set(await m.pass(120))).toEqual(new Set(["hub:claude:a"]));
    expect(await m.after(() => m.p.look({ locked: false, focused: true }))).toEqual(["grok"]);
  });

  it("unlocking into an unfocused window asks only what is due there", async () => {
    const m = make(["grok"]);
    await m.after(() => m.p.tick());
    m.p.look({ locked: true });
    await m.pass(30);
    expect(await m.after(() => m.p.look({ locked: false }))).toEqual([]);
    expect(await m.pass(30)).toEqual(["grok"]);
  });

  it("one line of a tool at 80% keeps the interval for all its lines, and for no other tool", async () => {
    const m = make(["claude", "claude@b", "grok"], (s) => (s === "claude@b" ? rows({ usedPercent: 80, resetsAt: T + 12 * MIN }) : rows({ usedPercent: 79 })));
    await m.after(() => m.p.tick());
    await m.settle();
    expect(await m.pass(5)).toEqual(["claude", "claude@b"]);
  });

  it("asks to save only when a check ended or the sources changed", async () => {
    const m = make(["grok"]);
    await m.after(() => m.p.tick());
    expect(m.saves).toEqual([false, true]);
    m.p.look({ focused: true }); m.p.look({ focused: true });
    expect(m.saves).toEqual([false, true, false]);
    m.p.setSources(["grok", "kimi"]);
    expect(m.saves[3]).toBe(true);
  });
});
