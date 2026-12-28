// 0.4: fixed colours, widget layout, per-widget ranges, chart data and settings checks.
import { beforeAll, describe, expect, it } from "vitest";
import { cleanDashboards, newElement, pack, STARTERS } from "../src/shared/dashboards";
import { burn, heartbeat, readWritten, select, spark } from "../src/shared/dashdata";
import { period, totalOf } from "../src/shared/query";
import { cleanLookPatch, type ModelPrice, type UsageRecord } from "../src/shared/types";
import { initials } from "../src/shared/projects";

beforeAll(() => { process.env.TZ = "UTC"; });
const NOW = Date.parse("2026-10-20T12:30:00Z");
const P1: ModelPrice = { input: 1e-6, output: 2e-6, cacheRead: 1e-7, cacheWrite: 1e-6, cacheWrite1h: 2e-6 };
const price = (m: string) => (m === "free" ? null : P1);
const rec = (minAgo: number, model: string, input: number, output: number, tool: UsageRecord["tool"] = "claude", cacheRead: number | null = 0): UsageRecord =>
  ({ ts: NOW - minAgo * 60e3, tool, model, project: "/p", input, cacheRead, cacheWrite: 10, cacheWrite1h: 0, output });

describe("widget layout", () => {
  it("packs widgets into the first free place, filling gaps", () => {
    const p = pack([{ w: 6, h: 2 }, { w: 12, h: 1 }, { w: 6, h: 1 }, { w: 3, h: 1 }], 12);
    expect(p).toEqual([{ c: 0, r: 0, w: 6 }, { c: 0, r: 2, w: 12 }, { c: 6, r: 0, w: 6 }, { c: 6, r: 1, w: 3 }]);
  });
  it("never places a widget wider than the grid", () => {
    expect(pack([{ w: 12, h: 1 }], 6)).toEqual([{ c: 0, r: 0, w: 6 }]);
  });
});

describe("dashboards from 0.3", () => {
  it("moves the page range into each widget and Half or Wide into columns", () => {
    const [d] = cleanDashboards([{ id: "d", name: "Main", range: "30d", scope: {}, elements: [{ id: "a", kind: "activity", wide: true }, { id: "b", kind: "heatmap", wide: false }] }]);
    expect(d.elements.map((e) => [e.range, e.w, e.wide])).toEqual([["30d", 12, true], ["30d", 6, false]]);
  });
  it("keeps 0.4 fields and drops bad ones", () => {
    const [d] = cleanDashboards([{ id: "d", name: "X", elements: [{ id: "a", kind: "bars", w: 4, h: 3, range: "month", title: "  Mine ", hideNames: 1, tool: "nope" }, { id: "b", kind: "bogus" }] }]);
    expect(d.elements).toHaveLength(1);
    expect(d.elements[0]).toMatchObject({ w: 4, h: 3, range: "month", title: "Mine", hideNames: true, tool: null });
  });
  it("starters build valid dashboards", () => {
    for (const s of STARTERS) expect(cleanDashboards([s.make()])[0].elements.length).toBeGreaterThan(0);
    expect(newElement("limits").w).toBe(4);
  });
});

describe("calendar ranges", () => {
  it("Today, This week and This month start at local midnight, Monday and the 1st", () => {
    expect(new Date(period("today", "hour", NOW).start).toISOString()).toBe("2026-10-20T00:00:00.000Z");
    expect(new Date(period("week", "day", NOW).start).toISOString()).toBe("2026-10-19T00:00:00.000Z"); // a Monday
    expect(new Date(period("month", "day", NOW).start).toISOString()).toBe("2026-10-01T00:00:00.000Z");
  });
});

describe("chart data", () => {
  const recs = [rec(1, "a", 100, 10), rec(3, "a", 50, 5), rec(30, "b", 20, 2, "codex", null), rec(90, "c", 10, 1, "muse"), rec(60 * 24 * 3, "free", 5, 5)];
  const { cur, P } = select(recs, { tools: [], models: [], projects: [] }, "7d", NOW);
  const all = cur.reduce((s, r) => s + totalOf(r), 0);
  it("spark, and read and written, conserve the total", () => {
    expect(spark(cur, P, "total", price).reduce<number>((a, b) => a + (b ?? 0), 0)).toBe(all);
    const rw = readWritten(cur, P, "tool", price, 6);
    expect(rw.up.flat().reduce((a, b) => a + b, 0) + rw.down.flat().reduce((a, b) => a + b, 0)).toBe(all);
  });
  it("burn counts unpriced responses apart and projects the month at the recent pace", () => {
    const b = burn(recs, { tools: [], models: [], projects: [] }, NOW, price);
    expect(b.unpriced).toBe(1);
    expect(b.daysInMonth).toBe(31);
    expect(b.projected).toBeGreaterThanOrEqual(b.spent);
  });
  it("burn paces on days with priced cost; a day with only unpriced responses is not a $0 day", () => {
    const week = [rec(0, "a", 70e6, 0), ...[1, 2, 3, 4, 5, 6].map((d) => rec(d * 1440, "free", 10, 1, "muse"))];
    const b = burn(week, { tools: [], models: [], projects: [] }, NOW, price);
    expect(b.perDay, "one $70 day, not $70 over seven days").toBeCloseTo(70);
    expect(b.dailyUnpriced.slice(13, 20)).toEqual([1, 1, 1, 1, 1, 1, 0]);
    expect(b.daily[19]).toBeCloseTo(70);
  });
  it("burn shows no pace and no projection when the last 7 days hold unpriced responses and nothing priced", () => {
    const spentEarlier = rec(10 * 1440, "a", 70e6, 0);
    const b = burn([spentEarlier, ...[0, 1, 2, 3, 4, 5, 6].map((d) => rec(d * 1440, "free", 10, 1, "muse"))], { tools: [], models: [], projects: [] }, NOW, price);
    expect(b.spent).toBeCloseTo(70);
    expect(b.perDay, "no pace built from $0").toBeNull();
    expect(b.projected).toBeNull();
    const quiet = burn([spentEarlier], { tools: [], models: [], projects: [] }, NOW, price);
    expect(quiet.perDay, "a week with no use at all is a measured $0 pace").toBe(0);
    expect(quiet.projected).toBeCloseTo(70);
  });
  it("heartbeat: live within 5 minutes, idle within the hour, absent after", () => {
    const beats = heartbeat([...recs].sort((a, b) => a.ts - b.ts), NOW);
    expect(beats.map((b) => [b.model, b.live])).toEqual([["a", true], ["b", false]]);
    expect(beats.find((b) => b.model === "a")!.recent).toBe(2);
    expect(beats.some((b) => b.model === "c")).toBe(false); // 90 minutes ago
  });
});

describe("settings from the page", () => {
  it("keeps valid appearance fields and drops the rest", () => {
    expect(cleanLookPatch({ background: "aurora", density: "huge" as never, motion: "reduced", colors: { "family:claude": "#112233", "model:x": "red", bad: "#000000" }, lastPage: "limits" }))
      .toEqual({ background: "aurora", motion: "reduced", colors: { "family:claude": "#112233" }, lastPage: "limits" });
  });
});

describe("project icon tiles", () => {
  it("uses the first two letters, or two initials", () => {
    expect(initials("toolstat")).toBe("To");
    expect(initials("paper-boat")).toBe("PB");
    expect(initials("repo › feature-x")).toBe("FX");
  });
  it("keeps an emoji whole, where half of one shows as a broken character", () => {
    expect(initials("🚀 launch")).toBe("🚀");
    expect(initials("🎬reel")).toBe("🎬");
  });
  it("uses one wide letter: two do not fit the tile and break into halves", () => {
    expect(initials("人工智能助手")).toBe("人");
    expect(initials("プロジェクト 一")).toBe("プ");
    expect(initials("مشروع التقارير")).toBe("ما");
  });
});

describe("a month in which the clock skips midnight", () => {
  it("burn counts the first hour of the month on the day of the change", () => {
    const zone = process.env.TZ;
    process.env.TZ = "America/Santiago";
    try {
      const now = new Date(2026, 8, 6, 15).getTime(), first: UsageRecord = { ...rec(0, "a", 70e6, 0), ts: new Date(2026, 8, 1, 0, 30).getTime() };
      expect(burn([first], { tools: [], models: [], projects: [] }, now, price).daily[0]).toBeCloseTo(70);
    } finally {
      process.env.TZ = zone;
    }
  });
});
