import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { period } from "../src/shared/query";
import type { DashRange } from "../src/shared/types";

// No layout under Node: a chart's measured box starts at a drawable size so its SVG renders.
vi.mock("react", async (real) => {
  const React = await real<typeof import("react")>();
  const useState = ((init: unknown) => React.useState(init && typeof init === "object" && "w" in init && "h" in init && (init as { w: number }).w === 0 ? { w: 444, h: 226 } : init)) as typeof React.useState;
  return { ...React, default: { ...React, useState }, useState };
});
(globalThis as any).window = { toolstat: {} };
const { joinHours, TimeChart } = await import("../src/renderer/src/dash/charts");

beforeAll(() => { process.env.TZ = "UTC"; });
const NOW = Date.parse("2026-10-20T12:30:00Z");
const look = { g: "model" as const, name: (_g: string, k: string) => k, color: (_g: string, k: string) => `#${k}`, pick: () => {}, hide: false };
const data = (range: DashRange, vals: (number | null)[][], more: object = {}) => ({ P: period(range, "day", NOW), range: "30d" as const, keys: ["aa0000", "bb0000"], vals, ...more });
const draw = (d: ReturnType<typeof data>, share = false) => renderToStaticMarkup(createElement(TimeChart, { data: d, share, fmt: String, look, aria: "x" }));
const bars = (html: string, color: string) => [...html.matchAll(new RegExp(`y="([\\d.]+)" width="[\\d.]+" height="([\\d.]+)" rx="[\\d.]+" fill="#${color}"`, "g"))].map((m) => ({ y: Number(m[1]), h: Number(m[2]) }));
const week = (...v: (number | null)[]) => [...v, ...Array(7 - v.length).fill(0)];

describe("bars over time", () => {
  it("draws each value on one linear scale, stacked", () => {
    const html = draw(data("7d", [week(100, 50), week(100, 0)])), a = bars(html, "aa0000"), b = bars(html, "bb0000");
    expect(html).toContain(">200<");
    expect([a.length, b.length]).toEqual([2, 1]);
    expect((a[0].h + 1) / (a[1].h + 1)).toBeCloseTo(2);
    expect(b[0].y + b[0].h + 1, "the second sits on the first").toBeCloseTo(a[0].y);
  });

  it("as shares, every bar with usage reaches 100% and an empty day stays empty", () => {
    const html = draw(data("7d", [week(30, 0, 5), week(10, 0, 5)]), true), a = bars(html, "aa0000"), b = bars(html, "bb0000");
    expect(a).toHaveLength(2);
    expect((a[0].h + 1) / (b[0].h + 1)).toBeCloseTo(3);
    expect(a[0].h + b[0].h).toBeCloseTo(a[1].h + b[1].h);
  });

  it("hours joined into one bar stay unpriced when only empty hours stand beside the unpriced one", () => {
    const P = period("7d", "hour", NOW), row = P.buckets.map((_, i) => (i === 0 ? null : 0)) as (number | null)[];
    expect(joinHours({ P, range: "7d", keys: ["m"], vals: [row] }, 200).vals[0][0]).toBeNull();
    row[1] = 4;
    expect(joinHours({ P, range: "7d", keys: ["m"], vals: [row] }, 200).vals[0][0]).toBe(4);
  });

  it("draws written on read's scale: equal amounts are equal lengths", () => {
    const html = draw(data("7d", [week(100, 40), week()], { down: [week(100, 10), week()] })), a = bars(html, "aa0000");
    expect(a).toHaveLength(4);
    expect(a[0].h).toBeCloseTo(a[1].h);
    expect((a[2].h + 1) / (a[3].h + 1)).toBeCloseTo(4);
    expect(html).toContain("79% of read");
  });

  it("two charts with unpriced days reference only their own hatch", () => {
    const d = data("7d", [week(null, 1), week()], { unpriced: [week(2), week()] });
    const html = renderToStaticMarkup(createElement(Fragment, null, ...[0, 1].map((k) => createElement(TimeChart, { key: k, data: d, fmt: String, look, aria: "x" }))));
    const own = html.split('<div class="chart">').slice(1).map((c) => [/<pattern id="([^"]+)"/.exec(c)![1], ...new Set([...c.matchAll(/fill="url\(#([^)]+)\)"/g)].map((m) => m[1]))]);
    expect(own.map((ids) => new Set(ids).size)).toEqual([1, 1]);
    expect(own[0][0]).not.toBe(own[1][0]);
  });

  it("names each day once under an hourly week, also a day whose clock skips midnight or has it twice", () => {
    for (const [zone, now, days] of [["Africa/Cairo", "2026-04-26T15:00:00Z", ["Apr 20", "Apr 22", "Apr 24", "Apr 26"]], ["America/Havana", "2026-11-01T20:00:00Z", ["Oct 26", "Oct 28", "Oct 30", "Nov 1"]]] as const) {
      process.env.TZ = zone;
      const P = period("week", "hour", Date.parse(now)), html = draw({ P, range: "week" as never, keys: ["aa0000"], vals: [P.buckets.map(() => 1)] });
      expect([...html.matchAll(/>([A-Z][a-z]{2} \d+)</g)].map((m) => m[1]), zone).toEqual(days);
    }
    process.env.TZ = "UTC";
  });

  it("joins hours into steps of the local day when a bar would be too thin, and keeps every token", () => {
    const P = period("7d", "hour", NOW), vals = [P.buckets.map((_, i) => i)], un = [P.buckets.map((_, i) => i % 2)], sum = (a: (number | null)[]) => a.reduce<number>((x, y) => x + (y ?? 0), 0);
    const d = { P, range: "7d" as const, keys: ["a"], vals, unpriced: un };
    expect(joinHours(d, 4000).k).toBe(1);
    for (const width of [900, 400, 150, 20]) {
      const j = joinHours(d, width);
      expect(j.k, `${width} px`).toBeGreaterThan(1);
      expect([sum(j.vals[0]), sum(j.unpriced![0])]).toEqual([sum(vals[0]), sum(un[0])]);
      for (const i of j.at.slice(1)) expect(new Date(P.buckets[i].t).getHours() % j.k).toBe(0);
    }
    expect(joinHours({ ...d, vals: [P.buckets.map(() => null)] }, 150).vals[0].every((v) => v === null), "only unpriced stays unpriced, never 0").toBe(true);
  });
});
