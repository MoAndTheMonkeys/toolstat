// The dashboard grid on react-grid-layout: saved places, their one-time migration from 0.4, and the no-scroll fit.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cleanDashboards, defaultDashboard, newElement, STARTERS, type DashElement } from "../src/shared/dashboards";
import { firstFree, fit, fitPx, GAP, moveBy, ROW, settle } from "../src/renderer/src/dash/layout";

const places = (els: DashElement[]) => els.map((e) => [e.id, e.x, e.y]);
// A 0.4.4 dashboards.json entry: order, widths and heights, no places.
const OLD = { id: "d", name: "Main", range: "7d", scope: {}, updatedAt: 1, elements: [
  { id: "a", kind: "kpis", w: 12, h: 1, range: "7d", keepWidth: false, wide: true },
  { id: "b", kind: "heatmap", w: 6, h: 2, range: "7d", wide: false },
  { id: "c", kind: "bars", w: 4, h: 1, range: "30d", wide: false },
  { id: "d", kind: "limits", w: 4, h: 1, range: "7d", wide: false },
] };

describe("saved places", () => {
  it("migrates a 0.4 board once with pack(), so it opens looking the same", () => {
    const [d] = cleanDashboards([OLD]);
    expect(places(d.elements)).toEqual([["a", 0, 0], ["b", 0, 1], ["c", 6, 1], ["d", 6, 2]]);
    // Saved again and read back, the places are kept as they are.
    expect(places(cleanDashboards(JSON.parse(JSON.stringify([d])))[0].elements)).toEqual(places(d.elements));
  });
  it("keeps good places, free placement included", () => {
    const els = [{ ...OLD.elements[1], x: 6, y: 3 }, { ...OLD.elements[2], x: 0, y: 0 }];
    expect(places(cleanDashboards([{ ...OLD, elements: els }])[0].elements)).toEqual([["b", 6, 3], ["c", 0, 0]]);
  });
  it("lays a board out again when a place is missing, outside the grid, fractional or overlapping", () => {
    const bad: unknown[][] = [
      [{ ...OLD.elements[1], x: 0, y: 0 }, { ...OLD.elements[2] }],
      [{ ...OLD.elements[1], x: 8, y: 0 }, { ...OLD.elements[2], x: 0, y: 0 }],
      [{ ...OLD.elements[1], x: 0.5, y: 0 }, { ...OLD.elements[2], x: 6, y: 0 }],
      [{ ...OLD.elements[1], x: 0, y: -1 }, { ...OLD.elements[2], x: 6, y: 0 }],
      [{ ...OLD.elements[1], x: "0", y: 0 }, { ...OLD.elements[2], x: 6, y: 0 }],
      [{ ...OLD.elements[1], x: 0, y: 0 }, { ...OLD.elements[2], x: 4, y: 1 }],
    ];
    for (const elements of bad) expect(places(cleanDashboards([{ ...OLD, elements }])[0].elements)).toEqual([["b", 0, 0], ["c", 6, 0]]);
  });
  it.each(STARTERS.map((s) => [s.id, s] as const))("%s starter: every widget inside 12 columns, none overlapping", (_, s) => {
    const els = s.make().elements;
    for (const e of els) expect(e.x >= 0 && e.x + e.w <= 12 && e.y >= 0).toBe(true);
    for (const a of els) for (const b of els) if (a !== b) expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y).toBe(true);
  });
  it("Wide puts Limits down the full left third and the Live board's charts beside it, three rows tall", () => {
    const els = STARTERS.find((s) => s.id === "wide")!.make().elements;
    expect(els.map(({ kind, x, y, w, h }) => [kind, x, y, w, h])).toEqual([
      ["limits", 0, 0, 4, 3], ["heatmap", 4, 0, 4, 1], ["bars", 8, 0, 4, 1], ["activity", 4, 1, 4, 1], ["share", 8, 1, 4, 1], ["mirror", 4, 2, 8, 1],
    ]);
    expect(els[0].keepWidth).toBe(true);
  });
  it("gives new and starter dashboards real places", () => {
    for (const d of [defaultDashboard(), ...STARTERS.map((s) => s.make())]) {
      const back = cleanDashboards([d])[0].elements;
      expect(places(back)).toEqual(places(d.elements));
      expect(d.elements.some((e) => e.y > 0)).toBe(true);
    }
  });
});

describe("board fit", () => {
  const board = (n: number) => Array.from({ length: n }, (_, k) => ({ ...newElement(k % 2 ? "bars" : "heatmap"), id: `e${k}`, x: (k % 2) * 6, y: Math.floor(k / 2) * 2 }));
  const shown = (f: ReturnType<typeof fit>) => ({ w: f.W * f.scale, h: (f.rows * f.rowH + (f.rows - 1) * GAP) * f.scale });
  it("never scrolls: the drawn board fits the box at every size", () => {
    for (const [n, w, h] of [[4, 1568, 760], [12, 1232, 590], [18, 1032, 1700], [30, 1232, 590], [1, 300, 200]]) {
      const f = fit(board(n), w, h);
      const s = shown(f);
      expect(s.w).toBeLessThanOrEqual(w + 0.5);
      expect(s.h).toBeLessThanOrEqual(h + 0.5);
      for (const it of f.items) expect(it.x + it.w).toBeLessThanOrEqual(12);
    }
  });
  it("no part of a dashboard scrolls: only a page, the tab bar, the selection panel and dialogs may", () => {
    const css = readFileSync("src/renderer/src/styles.css", "utf8").replace(/\/\*[^]*?\*\//g, "");
    const scrolls = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => /overflow(-[xy])?:\s*(auto|scroll)/.test(m[2])).map((m) => m[1].trim());
    expect(scrolls).toEqual([".content", ".tabs", ".selpanel", ".onboard", ".dbox"]);
    expect(css).toMatch(/\.content:has\(> \.dash\) \{ overflow: hidden; \}/);
  });
  it("stretches rows into spare height", () => {
    const f = fit(board(2), 1568, 760);
    expect(f.scale).toBe(1);
    expect(f.rowH).toBeGreaterThan(ROW);
  });
  it("narrows to more charts per row on a wide window, but never a width set by hand", () => {
    const els = Array.from({ length: 6 }, (_, k) => ({ ...newElement("activity"), id: `e${k}`, x: 0, y: k * 2 }));
    const f = fit(els, 2400, 700);
    expect(Math.max(...f.items.map((it) => it.w))).toBeLessThan(12);
    const kept = fit(els.map((e, k) => (k === 0 ? { ...e, keepWidth: true } : e)), 2400, 700);
    expect(kept.items.find((it) => it.i === "e0")!.w).toBe(12);
  });
});

describe("Wide on a landscape screen", () => {
  const LIMITS_HEAD = 84, LIMITS_LINE = 36;
  const need = (lines: number) => LIMITS_HEAD + LIMITS_LINE * lines;
  const boardInWindow: Record<string, [number, number]> = { "1920x1080": [1853, 881], "1728x1117": [1661, 917], "2560x1440": [2493, 1241] };
  it.each(Object.entries(boardInWindow))("a %s window shows 14 Limits lines whole, and 18 while checks start, at full size", (_, [w, h]) => {
    const els = STARTERS.find((s) => s.id === "wide")!.make().elements, id = els[0].id;
    for (const lines of [14, 18]) {
      const f = fitPx(els, w, h, { [id]: need(lines) });
      expect(f.scale).toBe(1);
      expect(f.items.find((it) => it.i === id)!.h - GAP).toBeGreaterThanOrEqual(need(lines));
    }
  });
});

describe("changes to places", () => {
  const els = (): DashElement[] => [{ ...newElement("bars"), id: "a", w: 6, h: 1, x: 0, y: 0 }, { ...newElement("bars"), id: "b", w: 6, h: 1, x: 6, y: 0 }, { ...newElement("bars"), id: "c", w: 4, h: 1, x: 8, y: 3 }];
  it("settles overlaps and keeps a dropped widget's column", () => {
    const s = settle(els().map((e) => (e.id === "a" ? { ...e, w: 8 as const } : e)));
    for (const a of s) for (const b of s) if (a !== b) expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y).toBe(true);
    expect(s.find((e) => e.id === "c")!.x).toBe(8);
  });
  it("moves earlier and later in reading order", () => {
    expect(moveBy(els(), "b", -1).map((e) => e.id)).toEqual(["b", "a", "c"]);
    expect(moveBy(els(), "a", -1)).toEqual(els());
  });
  it("adds into the first hole", () => {
    expect(firstFree(els(), 4, 1)).toEqual({ x: 0, y: 1 });
  });
});
