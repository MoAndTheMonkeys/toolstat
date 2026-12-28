// The pace of a limit window from readings saved on this computer, and the sentence a row shows for it.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LimitHistory } from "../src/main/limits/history";
import { JsonStore } from "../src/main/store";
import { currentPeriod, paceOf, paceWarns, type PacePoint } from "../src/shared/limit-pace";
import { paceText } from "../src/shared/limit-rows";
import type { LimitSourceId, ToolLimitStatus } from "../src/shared/types";

const H = 3600e3, T0 = Date.parse("2026-10-27T08:00:00Z"), RESET = T0 + 5 * H;
const pt = (h: number, used: number, resetsAt: number | null = RESET): PacePoint => ({ at: T0 + h * H, used, resetsAt });
let dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "toolstat-pace-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs = []; });

describe("limit pace", () => {
  it("draws a line from the first reading since the last reset and says when the window runs out", () => {
    const points = [pt(-3, 90, T0 - H), pt(0, 10), pt(1, 30)];
    expect(currentPeriod(points, { resetsAt: RESET }).map((p) => p.used)).toEqual([10, 30]);
    const p = paceOf(points, { usedPercent: 40, resetsAt: RESET }, T0 + 1.5 * H)!;
    expect(p).toMatchObject({ since: T0, fullAt: T0 + 4.5 * H, beforeReset: true });
    expect(p.perHour).toBeCloseTo(20);
    expect(paceText(p, T0 + 1.5 * H)).toMatch(/^About 20% of this limit an hour since .*: at this pace it runs out about .*, before it resets$/);
  });

  it("lasts until the reset when the line reaches 100% after it", () => {
    const p = paceOf([pt(0, 10)], { usedPercent: 15, resetsAt: RESET }, T0 + H)!;
    expect(p).toMatchObject({ fullAt: null, beforeReset: false });
    expect(paceText(p, T0 + H)).toMatch(/lasts until it resets$/);
  });

  it("never claims a reset that isn't reported, and never warns for it", () => {
    const p = paceOf([pt(0, 10, null)], { usedPercent: 40, resetsAt: null }, T0 + H)!;
    expect(p).toMatchObject({ beforeReset: false });
    expect(paceText(p, T0 + H)).not.toMatch(/reset/);
    expect(paceWarns({ pace: p, windowMins: null }, T0 + H)).toBe(false);
    expect(paceWarns({ pace: { ...p, beforeReset: true }, windowMins: null }, T0 + H)).toBe(false);
  });

  it("warns when the readings cover a tenth of the window, or it runs out within 12 hours", () => {
    const week = 7 * 24 * 60, far = { perHour: 1, since: T0, fullAt: T0 + 60 * H, beforeReset: true }, near = { ...far, fullAt: T0 + 10 * H };
    expect(paceWarns({ pace: far, windowMins: week }, T0 + 2 * H)).toBe(false);
    expect(paceWarns({ pace: far, windowMins: week }, T0 + 17 * H)).toBe(true);
    expect(paceWarns({ pace: near, windowMins: week }, T0 + 2 * H)).toBe(true);
    expect(paceWarns({ pace: { ...far, fullAt: null, beforeReset: false }, windowMins: 300 }, T0 + H)).toBe(false);
  });

  it("says nothing under 30 minutes of history, after a reset, or without a reported use; a passed time is in the past", () => {
    expect(paceOf([pt(0, 10)], { usedPercent: 20, resetsAt: RESET }, T0 + 0.25 * H)).toBeNull();
    expect(paceOf([pt(0, 50)], { usedPercent: 5, resetsAt: RESET }, T0 + H)).toBeNull();
    expect(paceOf([pt(0, 50)], { usedPercent: null, resetsAt: RESET }, T0 + H)).toBeNull();
    expect(paceText(paceOf([pt(0, 10)], { usedPercent: 10, resetsAt: RESET }, T0 + H)!, T0 + H)).toMatch(/^No reported use since/);
    expect(paceText({ perHour: 20, since: T0, fullAt: T0 + 2 * H, beforeReset: true }, T0 + 3 * H)).toMatch(/at that pace it ran out about/);
  });
});

describe("limit history", () => {
  const status = (at: number, used: number, extra: object = {}, resetsAt: number | null = RESET) => ({ claude: { tool: "claude", source: "claude", lastAttempt: null, checking: false, nextCheckAt: null, consecutiveFailures: 0,
    lastGood: { tool: "claude", observedAt: at, toolVersion: null, ...extra, state: { kind: "rows", windows: [{ id: "5h", label: "5 h", usedPercent: used, resetsAt, windowMins: 300 }] } } } } as unknown as Record<LimitSourceId, ToolLimitStatus>);
  const M = 60e3;
  const written = (write: { mock: { calls: unknown[][] } }) => Object.values(write.mock.calls.at(-1)![1] as Record<string, PacePoint[]>)[0];
  const paceIn = (h: LimitHistory, s: Record<LimitSourceId, ToolLimitStatus>, now = s.claude.lastGood!.observedAt) => { const st = h.withPace(s, now).claude.lastGood!.state; return st.kind === "rows" ? st.windows[0].pace : undefined; };

  it("keeps a point only when a window's use or reset changes, and adds the pace for the page", () => {
    const h = new LimitHistory(new JsonStore(tmp()));
    h.record(status(T0, 10), T0);
    h.record(status(T0 + 0.5 * H, 10), T0 + 0.5 * H);
    h.record(status(T0 + H, 30), T0 + H);
    expect(paceIn(h, status(T0 + H, 30))).toMatchObject({ perHour: 20, since: T0 });
    expect(Object.values((h as unknown as { points: Record<string, PacePoint[]> }).points)[0]).toHaveLength(2);
  });

  it("takes a reset that moves by under a minute between reads for the same reading: no new point, no rewrite", () => {
    const store = new JsonStore(tmp());
    const write = vi.spyOn(store, "write");
    const h = new LimitHistory(store);
    h.record(status(T0, 10), T0);
    h.record(status(T0 + 5 * M, 10, {}, RESET + 400), T0 + 5 * M);
    h.record(status(T0 + 10 * M, 10, {}, RESET - 30e3), T0 + 10 * M);
    h.record(status(T0 + 15 * M, 10, {}, RESET + 59e3), T0 + 15 * M);
    expect(write).toHaveBeenCalledTimes(1);
    h.record(status(T0 + 20 * M, 10, {}, RESET + 3 * M), T0 + 20 * M);
    h.record(status(T0 + 25 * M, 20, {}, RESET + 3 * M), T0 + 25 * M);
    expect(write).toHaveBeenCalledTimes(3);
    expect(written(write)).toEqual([{ at: T0, used: 10, resetsAt: RESET }, { at: T0 + 20 * M, used: 10, resetsAt: RESET + 3 * M }, { at: T0 + 25 * M, used: 20, resetsAt: RESET + 3 * M }]);
  });

  it("drops the repeats an older version saved, once on load, and every saved reading keeps its pace", () => {
    const repeats = [pt(0, 10), { ...pt(5 / 60, 10), resetsAt: RESET + 400 }, { ...pt(10 / 60, 10), resetsAt: RESET - 30e3 }, { ...pt(0.25, 20), resetsAt: RESET + 200 }, { ...pt(20 / 60, 20), resetsAt: RESET + 90e3 },
      { ...pt(1, 20), resetsAt: RESET + 120e3 }, pt(2, 35), { ...pt(3, 35), resetsAt: RESET + 50e3 }, { ...pt(3.5, 35), resetsAt: RESET + 100e3 }, { ...pt(4, 35), resetsAt: RESET + 150e3 },
      { ...pt(5 + 1 / 60, 0), resetsAt: RESET + 5 * H }, { ...pt(5.1, 0), resetsAt: RESET + 5 * H + 1000 }, { ...pt(6, 12), resetsAt: RESET + 5 * H }];
    const unset = [pt(0, 5, null), pt(1, 5, null), pt(2, 7, null)];
    const dir = tmp();
    writeFileSync(join(dir, "limit-history.json"), JSON.stringify({ "claude//5h": repeats, "claude//weekly": unset }));
    const store = new JsonStore(dir);
    const write = vi.spyOn(store, "write");
    const h = new LimitHistory(store, T0 + 7 * H);
    expect(write).toHaveBeenCalledTimes(1);
    const kept = write.mock.calls[0][1] as Record<string, PacePoint[]>;
    expect(kept["claude//5h"]).toEqual([repeats[0], repeats[3], repeats[4], repeats[6], repeats[8], repeats[10], repeats[12]]);
    expect(kept["claude//weekly"]).toEqual([unset[0], unset[2]]);
    for (const [key, list] of [["claude//5h", repeats], ["claude//weekly", unset]] as const)
      for (const [i, p] of list.entries())
        expect(paceOf(kept[key].filter((k) => k.at <= p.at), { usedPercent: p.used, resetsAt: p.resetsAt }, p.at)).toEqual(paceOf(list.slice(0, i + 1), { usedPercent: p.used, resetsAt: p.resetsAt }, p.at));
    expect(paceIn(h, status(T0 + 7 * H, 20, {}, RESET + 5 * H))).toMatchObject({ since: T0 + (5 + 1 / 60) * H });
    const clean = new JsonStore(dir);
    const again = vi.spyOn(clean, "write");
    writeFileSync(join(dir, "limit-history.json"), JSON.stringify(kept));
    new LimitHistory(clean, T0 + 7 * H);
    expect(again).not.toHaveBeenCalled();
  });

  it("saves a reading when the saved file holds a line with no points", () => {
    const dir = tmp();
    writeFileSync(join(dir, "limit-history.json"), JSON.stringify({ "codex//weekly": [] }));
    const store = new JsonStore(dir);
    const write = vi.spyOn(store, "write");
    new LimitHistory(store).record(status(T0, 10), T0);
    expect(write.mock.calls.at(-1)![1]).toEqual({ "claude//5h": [{ at: T0, used: 10, resetsAt: RESET }] });
  });

  it("drops expired points a day at a time, not on every check, and never paces from a point past 40 days", () => {
    const D = 24 * H;
    const store = new JsonStore(tmp());
    const write = vi.spyOn(store, "write");
    const h = new LimitHistory(store);
    h.record(status(T0, 10, {}, null), T0);
    h.record(status(T0 + 2 * D, 20, {}, null), T0 + 2 * D);
    for (const day of [40.2, 40.5, 40.9]) h.record(status(T0 + day * D, 20, {}, null), T0 + day * D);
    expect(write).toHaveBeenCalledTimes(2);
    expect(paceIn(h, status(T0 + 40.5 * D, 30, {}, null), T0 + 40.5 * D)).toMatchObject({ since: T0 + 2 * D });
    h.record(status(T0 + 41.1 * D, 20, {}, null), T0 + 41.1 * D);
    expect(write).toHaveBeenCalledTimes(3);
    expect(written(write)).toEqual([{ at: T0 + 2 * D, used: 20, resetsAt: null }]);
  });

  it("takes a fresh reading as the baseline once the last point is past 40 days, in a run and on load", () => {
    const D = 24 * H, late = T0 + 40.5 * D;
    const h = new LimitHistory(new JsonStore(tmp()));
    h.record(status(T0, 10, {}, null), T0);
    h.record(status(late, 10, {}, null), late);
    expect(paceIn(h, status(late + H, 10, {}, null))).toMatchObject({ perHour: 0, since: late });
    const dir = tmp();
    writeFileSync(join(dir, "limit-history.json"), JSON.stringify({ "claude//5h": [pt(0, 10, null), { at: late - H, used: 10, resetsAt: null }] }));
    const loaded = new LimitHistory(new JsonStore(dir), late);
    expect(paceIn(loaded, status(late, 10, {}, null))).toMatchObject({ perHour: 0, since: late - H });
  });

  it("keeps each account's readings apart when a folder signs in to another account", () => {
    const h = new LimitHistory(new JsonStore(tmp()));
    h.record(status(T0, 10, { account: "a" }), T0);
    h.record(status(T0 + H, 40, { account: "b" }), T0 + H);
    expect(paceIn(h, status(T0 + H, 40, { account: "b" }))).toBeUndefined();
  });
  it("a clock corrected by a day lets the new window build its own pace", () => {
    const h = new LimitHistory(new JsonStore(tmp()));
    h.record(status(T0 + 24 * H, 80, {}, RESET + 24 * H), T0 + 24 * H);
    h.record(status(T0, 10), T0);
    h.record(status(T0 + H, 30), T0 + H);
    expect(paceIn(h, status(T0 + H, 30))).toMatchObject({ perHour: 20, since: T0 });
  });

  it("times a reading by the tool's own time, so a kept Muse reading read again does not move the pace", () => {
    const h = new LimitHistory(new JsonStore(tmp()));
    const muse = (at: number, asOf: number, used: number) => status(at, used, { freshness: { kind: "reported", asOf } });
    h.record(muse(T0, T0, 10), T0);
    h.record(muse(T0 + H, T0 + H, 40), T0 + H);
    const before = paceIn(h, muse(T0 + H, T0 + H, 40));
    h.record(muse(T0 + 3 * H, T0 + H, 40), T0 + 3 * H);
    expect(paceIn(h, muse(T0 + 3 * H, T0 + H, 40))).toEqual(before);
    expect(before!.perHour).toBeCloseTo(30);
  });

  it("starts empty from a damaged file, and skips a reading older than it keeps", () => {
    const dir = tmp();
    writeFileSync(join(dir, "limit-history.json"), JSON.stringify({ "claude//5h": [null] }));
    const store = new JsonStore(dir);
    const h = new LimitHistory(store);
    expect(() => h.record(status(T0, 10), T0)).not.toThrow();
    const old = new LimitHistory(new JsonStore(tmp()));
    old.record(status(T0 - 41 * 24 * H, 10), T0);
    expect(Object.keys((old as unknown as { points: Record<string, PacePoint[]> }).points)).toHaveLength(0);
  });
});
