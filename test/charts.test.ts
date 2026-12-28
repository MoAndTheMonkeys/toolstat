// What a person reads off the charts: every share, name and amount says what the records say.
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { costMix, duel, flow, heat, parts, table, totals } from "../src/shared/dashdata";
import { fmtTokens, period } from "../src/shared/query";
import type { ModelPrice, UsageRecord } from "../src/shared/types";
import { box } from "./sized";

vi.mock("react", async (real) => (await import("./sized")).sized(await real()));
(globalThis as any).window = { toolstat: {} };
const { BarsChart, CostMixChart, DuelChart, FlowChart, fmtMeasure, HeatmapChart, Kpis, TableChart, TimeChart } = await import("../src/renderer/src/dash/charts");
const { cellText, noteText } = await import("../src/renderer/src/dash/unpriced");

beforeEach(() => { process.env.TZ = "UTC"; box.w = 700; box.h = 250; });
const PRICE: ModelPrice = { input: 1e-6, output: 2e-6, cacheRead: 1e-7, cacheWrite: 1e-6, cacheWrite1h: 2e-6 };
const price = (m: string) => (m.startsWith("unpriced") ? null : PRICE);
const rec = (model: string, project: string | null, input: number): UsageRecord => ({ ts: 1, tool: "claude", model, project, input, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: 0 });
const look = { g: "project" as const, name: (_g: string, k: string) => k, color: () => "#888888", pick: () => {}, hide: false };
const html = (e: ReactElement) => renderToStaticMarkup(e).replaceAll("&lt;", "<");
/** The words of each SVG label of a class, without its hover title. */
const labels = (h: string, cls: string) => [...h.matchAll(new RegExp(`<text class="${cls}\\b.*?</text>`, "g"))].map((m) => m[0].replace(/<title>.*?<\/title>/, "").replace(/<\/?t[^>]*>|[\u2068\u2069]/g, ""));
const flowOf = (recs: UsageRecord[], m: "total" | "cost" = "total") => html(createElement(FlowChart, { of: (limit: number) => flow(recs, m, price, limit), m, look }));

describe("a cost flow with models that have no price", () => {
  const priced = ["a", "b", "c", "d"].map((m, i) => rec(m, `/p${i}`, 1e6 * (i + 1)));
  const nodes = (h: string) => [...h.matchAll(/<rect(?: class="node")? x="([\d.]+)" y="([\d.]+)" width="10" height="([\d.]+)"/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]), h: Number(m[3]) }));
  it.each([[1, 700, 250], [6, 700, 250], [20, 700, 250], [60, 700, 250], [60, 500, 110], [60, 380, 70]])("%i of them in a %i x %i chart: every block stays inside, and the priced ones keep their size", (n, w, h) => {
    box.w = w; box.h = h;
    const recs = [...priced, ...Array.from({ length: n }, (_, i) => rec(`unpriced${i}`, "/p0", 1000))], out = flowOf(recs, "cost"), right = nodes(out).filter((x) => x.x > w / 2);
    expect(Math.max(...nodes(out).map((x) => x.y + x.h))).toBeLessThanOrEqual(h);
    expect(right.reduce((a, x) => a + x.h, 0), "the blocks, not the gaps, fill the chart").toBeGreaterThan(h / 3);
    const f = flow(recs, "cost", price, 6);
    expect([f.right, f.links].map((x) => (x as { unpriced: number }[]).reduce((a, y) => a + y.unpriced, 0))).toEqual([n, n]);
  });
  it.each([[700, 250], [500, 110], [380, 70]])("with nothing priced at all, every block stays inside a %i x %i chart", (w, h) => {
    box.w = w; box.h = h;
    const out = nodes(flowOf(Array.from({ length: 60 }, (_, i) => rec(`unpriced${i}`, `/p${i}`, 1000)), "cost"));
    expect(out.length).toBeGreaterThan(4);
    expect(Math.max(...out.map((x) => x.y + x.h))).toBeLessThanOrEqual(h);
  });
  it("a Short chart with its note under it, 45 px high, cuts nothing off at the bottom", () => {
    box.w = 380; box.h = 45;
    for (const recs of [priced, [...priced, rec("unpriced1", "/p0", 5)]]) for (const m of ["total", "cost"] as const) expect(Math.max(...nodes(flowOf(recs, m)).map((x) => x.y + x.h))).toBeLessThanOrEqual(45);
  });
  it("names those with the most responses", () => {
    const recs = [...priced, ...Array.from({ length: 12 }, (_, i) => Array.from({ length: i + 1 }, () => rec(`unpriced${String.fromCharCode(97 + i)}`, "/p0", 5))).flat()];
    expect(flow(recs, "cost", price, 6).right.map((x) => [x.key, x.unpriced])).toEqual([["d", 0], ["c", 0], ["b", 0], ["a", 0], ["__other", 45], ["unpricedl", 12], ["unpricedk", 11], ["unpricedj", 10]]);
  });
  it("names each of a few", () => {
    expect(flow([...priced, rec("unpriced1", "/p0", 5), rec("unpriced2", "/p0", 5)], "cost", price, 3).right.map((x) => x.key)).toEqual(["d", "c", "b", "__other", "unpriced1", "unpriced2"]);
  });
});

describe("without a mouse", () => {
  const buttons = (h: string) => [...h.matchAll(/<text class="[rn]label"[^>]*role="button"[^>]*tabindex="0"[^>]*aria-label="([^"]+)"/g)].map((m) => m[1]);
  const recs = [rec("opus", "/p/one", 3e6), rec("sonnet", "/p/a-name-far-too-long-to-fit-beside-its-own-bar", 1e6), rec("opus", null, 5e5)];
  it("every name a click narrows to is a button Tab reaches, with its whole name", () => {
    const bars = html(createElement(BarsChart, { parts: parts(recs, "project", "total", price, 10), fmt: fmtTokens, look }));
    expect(buttons(bars)).toEqual(["/p/one", "/p/a-name-far-too-long-to-fit-beside-its-own-bar"]);
    expect(buttons(flowOf(recs))).toEqual(["/p/one", "/p/a-name-far-too-long-to-fit-beside-its-own-bar", "opus", "sonnet"]);
    for (const h of [bars, flowOf(recs)]) expect(h, "an image would hide its buttons").not.toContain('role="img"');
  });
  it("cost by token type has nothing to press", () => {
    expect(html(createElement(CostMixChart, { m: costMix(recs, price), look }))).not.toContain('role="button"');
  });
  it("a chart over time, the heatmap and head to head say their figures", () => {
    const NOW = Date.parse("2026-10-20T12:30:00Z"), P = period("7d", "day", NOW), week = (...v: number[]) => [...v, ...Array(7 - v.length).fill(0)];
    const time = (more: object, share = false) => /aria-label="([^"]+)"><g|aria-label="([^"]+)"/.exec(html(createElement(TimeChart, { data: { P, range: "30d", keys: ["opus", "sonnet"], vals: [week(2e6, 1e6), week(1e6)], ...more }, share, fmt: fmtTokens, look, aria: "Usage over time" })))![0];
    expect(time({})).toContain("Usage over time. opus 3M, sonnet 1M.");
    expect(time({}, true)).toContain("Usage over time. opus 75%, sonnet 25%.");
    expect(time({ down: [week(5e5), week()] })).toContain("Usage over time. opus 3M read and 500K written, sonnet 1M read and 0 written.");
    const used = [rec("opus", "/p", 5e6), { ...rec("sonnet", "/p", 1e6), ts: 1 + 36e5 }];
    expect(html(createElement(HeatmapChart, { ...heat(used, "total", price), cells: "layers", m: "total", look }))).toContain("Busiest: Thu 12 AM, 5M.");
    const d = duel([rec("a", "/p", 3), rec("b", "/p", 1)].map((r) => ({ ...r, ts: NOW })), { tools: [], models: [], projects: [] }, "24h", NOW, "model", "total", price, 6)!;
    expect(html(createElement(DuelChart, { d, m: "total", look, range: "24h", avg: "day" }))).toContain("Latest: a 75%, b 25%.");
  });
});

describe("small amounts of money", () => {
  const usd = (v: number) => fmtMeasure("cost", v);
  it("a ranking of a few cents draws its longest bar as long as one of many dollars", () => {
    const longest = (tokens: number) => Number(/<rect x="[\d.]+" y="[\d.]+" width="([\d.]+)"/.exec(html(createElement(BarsChart, { parts: parts([rec("m", "a", tokens), rec("m", "b", tokens / 2)], "project", "cost", price, 10), fmt: usd, look })))![1]);
    expect(longest(20_000)).toBeCloseTo(longest(200e6), -1.5);
  });
  it.each([0.004, 0.02, 0.09, 0.9, 9, 1100])("the axis of a chart up to $%d names every line with its own amount", (max) => {
    const P = period("7d", "day", Date.parse("2026-10-20T12:30:00Z")), out = html(createElement(TimeChart, { data: { P, range: "30d", keys: ["a"], vals: [[max, 0, 0, 0, 0, 0, 0]] }, fmt: usd, look, aria: "x" }));
    const ticks = [...out.matchAll(/y1="([\d.]+)" y2="[\d.]+"><\/line><text class="tick"[^>]*>([^/]*)<\/text>/g)].map((m) => ({ y: Number(m[1]), v: Number(m[2].replace(/[$,]/g, "")) }));
    expect(ticks.length).toBeGreaterThan(2);
    const step = ticks[1].v - ticks[0].v, px = ticks[0].y - ticks[1].y;
    for (const t of ticks) expect(t.v, JSON.stringify(ticks)).toBeCloseTo(((ticks[0].y - t.y) / px) * step, 9);
  });
});

describe("numbers", () => {
  it("rounds up to the next unit: 1M, not 1000K", () => {
    expect([999, 999_499, 999_500, 999_999, 999_999_999, 12_345].map(fmtTokens)).toEqual(["999", "999K", "1M", "1M", "1B", "12.3K"]);
  });
  it("counts read the same way as amounts on a computer set to another language", () => {
    const real = Number.prototype.toLocaleString;
    Number.prototype.toLocaleString = function (l?: Intl.LocalesArgument, o?: Intl.NumberFormatOptions) { return real.call(this, l ?? "de-DE", o); };
    try {
      const t = totals(Array.from({ length: 1234 }, () => rec("m", "/a", 1e6)), price), un = totals(Array.from({ length: 1234 }, () => rec("unpriced", "/a", 1)), price);
      expect(html(createElement(Kpis, { cur: t, prev: t, comparable: true, why: "" }))).toContain(">1,234<");
      expect(html(createElement(Kpis, { cur: un, prev: un, comparable: true, why: "" }))).toContain("1,234 unpriced");
      expect(html(createElement(TableChart, { rows: table([...Array(1234)].map(() => rec("m", "/a", 1)), "project", price), g: "project", look }))).toContain(">1,234<");
      expect(cellText(null, 1234, String) + noteText([{ model: "m", responses: 1234 }], look.name, false)).not.toContain("1.234");
    } finally { Number.prototype.toLocaleString = real; }
  });
});

describe("long names", () => {
  const bars = (projects: string[]) => html(createElement(BarsChart, { parts: parts(projects.map((p, i) => rec("m", p, 1000 - i)), "project", "total", price, 10), fmt: String, look }));
  const twins = ["whatsapp-automation-service › agent-1", "whatsapp-automation-service › agent-2", "whatsapp-automation-service"];
  it("two names that differ only at the end stay apart when cut", () => {
    for (const shown of [labels(bars(twins), "rlabel"), labels(flowOf(twins.map((p, i) => rec("m", p, 1000 - i))), "nlabel").slice(0, 3)]) {
      expect(new Set(shown.map((t) => t.replace(/ \d+%$/, ""))).size, shown.join(" | ")).toBe(3);
      expect(shown[0]).toMatch(/^whats.*….*agent-1/);
    }
  });
  it("a name nothing else is cut like keeps its beginning", () => {
    expect(labels(bars(["a-very-long-project-name-that-goes-on-and-on", "b"]), "rlabel")[0]).toBe("a-very-long-project-name-t…");
  });
  it("a Chinese name takes the room its wide letters need, and its bar starts after it", () => {
    const name = "人工智能助手项目", out = bars([name, "b"]);
    expect(labels(out, "rlabel")[0]).toBe(name);
    expect(Number(/<rect x="([\d.]+)"/.exec(out)![1])).toBeGreaterThanOrEqual(name.length * 12.5);
    const long = labels(bars([name.repeat(4), "b"]), "rlabel")[0];
    expect(long.length * 12.5).toBeLessThan(200);
  });
  it("an Arabic or Hebrew name keeps its share in one piece beside it", () => {
    // Without isolates the browser lays "18%" out around the name: "18 name %".
    const out = flowOf([rec("m", "مشروع التقارير", 1)]);
    expect(out).toContain("\u2068مشروع التقارير\u2069 <tspan");
  });
  it("never cuts an emoji in half", () => {
    for (let n = 1; n < 40; n++) for (const t of labels(bars(["x".repeat(n) + "🎬🎬🎬🎬🎬🎬🎬🎬🎬🎬🎬🎬🎬🎬🎬🎬", "b"]), "rlabel")) expect(t).not.toMatch(/\p{Cs}/u);
  });
});

describe("small shares", () => {
  const recs = [rec("big", "/a", 1e6), rec("small", "/b", 3000), rec("speck", "/c", 100)];
  it("a project and a model that were used never show 0%, and one that is not alone never shows 100%", () => {
    expect(labels(flowOf(recs), "nlabel")).toEqual(["/a 99.7%", "/b 0.3%", "/c <0.1%", "big 99.7%", "small 0.3%", "speck <0.1%"]);
    const t = html(createElement(TableChart, { rows: table(recs, "project", price), g: "project", look }));
    expect([...t.matchAll(/num"> ([^<]*<?[\d.]+%)<\/span><\/td><\/tr>/g)].map((m) => m[1])).toEqual(["99.7%", "0.3%", "<0.1%"]);
  });
  it("a project alone has 100%", () => {
    expect(labels(flowOf([rec("m", "/a", 5)]), "nlabel")).toEqual(["/a 100%", "m 100%"]);
  });
});
