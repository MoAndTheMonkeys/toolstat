import { describe, expect, it } from "vitest";
import { emptyScope, type Scope } from "../src/shared/dashboards";
import { select, selector } from "../src/shared/dashdata";
import { addDays, floorDay, H, RANGES } from "../src/shared/query";
import type { DashRange, UsageRecord } from "../src/shared/types";

const NOW = new Date(2026, 11, 7, 14, 20).getTime();
const RANGE_IDS = Object.keys(RANGES) as DashRange[];
const rec = (ts: number, model = "m-a"): UsageRecord => ({ ts, tool: "claude", model, project: null, input: 1, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: 1 });

describe.each(RANGE_IDS)("selection for %s", (range) => {
  const records = Array.from({ length: 400 }, (_, i) => rec(NOW - 50 * 60e3 - i * 4.1 * H, i % 2 ? "m-a" : "m-b"));

  it("keeps the same current and previous lists while the clock moves inside one bucket with no record crossing an edge", () => {
    const pick = selector(), s = emptyScope();
    const first = pick(records, s, range, NOW + 1000);
    const later = pick(records, s, range, NOW + 1000 + 30e3);
    expect(later.cur).toBe(first.cur);
    expect(later.prev).toBe(first.prev);
  });

  it("gives a new current list when a record's time is reached", () => {
    const pick = selector(), s = emptyScope();
    const soon = [...records, rec(NOW + 10e3)];
    const before = pick(soon, s, range, NOW);
    const after = pick(soon, s, range, NOW + 20e3);
    expect(after.cur).not.toBe(before.cur);
    expect(after.cur).toHaveLength(before.cur.length + 1);
  });
});

it("takes in an older record the millisecond the previous period reaches back to it, and a new one the millisecond the clock reaches it", () => {
  const s = emptyScope(), at = NOW + 60e3, soon = NOW + 90e3, start = select([], s, "7d", NOW).P.start;
  const records = [rec(NOW - H), rec(2 * start - 1 - at), rec(soon)].sort((a, b) => a.ts - b.ts);
  const pick = selector();
  const counts = (now: number) => { const got = pick(records, s, "7d", now); expect(got).toEqual(select(records, s, "7d", now)); return [got.cur.length, got.prev.length]; };
  expect([at - 1, at, soon - 1, soon].map(counts)).toEqual([[1, 0], [1, 1], [1, 1], [2, 1]]);
});

type Sel = ReturnType<typeof select>;
const same = (a: Sel, b: Sel) => JSON.stringify(a.P) === JSON.stringify(b.P) && [a.cur, a.prev].every((l, k) => { const m = k ? b.prev : b.cur; return l.length === m.length && l.every((r, i) => r === m[i]); });

it("equals select() at every clock reading of a sweep across hour, day, week and month edges, for every range", () => {
  const s: Scope = { tools: [], models: ["m-a"], projects: [] };
  const base = floorDay(new Date(2026, 10, 30).getTime());
  const edges = [0, 1, 2, 7].flatMap((d) => [0, 1, 23].map((h) => addDays(base, d) + h * H)).flatMap((t) => [t - 1, t, t + 1]);
  const sweep = [...edges, ...Array.from({ length: 400 }, (_, i) => base + i * 7 * 60e3 + 7)].sort((a, b) => a - b);
  const records: UsageRecord[] = [];
  for (let t = base - 200 * 86400e3; t < base + 8 * 86400e3; t += 97 * 60e3 + 13) records.push(rec(t, "m-a"), rec(t + 1, "m-b"));
  for (const t of edges) records.push(rec(t, "m-a"));
  records.sort((a, b) => a.ts - b.ts);
  const wrong: { range: DashRange; now: number }[] = [];
  for (const range of RANGE_IDS) {
    const pick = selector();
    for (const now of [...sweep, ...[...sweep].reverse()]) if (!same(pick(records, s, range, now), select(records, s, range, now))) wrong.push({ range, now });
  }
  expect(wrong).toEqual([]);
});
