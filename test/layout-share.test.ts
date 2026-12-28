// Resizing a widget gives the difference to the widget that shares the moved edge, as Windows snaps two windows.
import { describe, expect, it } from "vitest";
import { GAP, resizeShared } from "../src/renderer/src/dash/layout";
import { newElement, type DashElement } from "../src/shared/dashboards";

const el = (id: string, x: number, y: number, w: number, h: number): DashElement => ({ ...newElement("bars"), id, x, y, w: w as DashElement["w"], h: h as DashElement["h"] });
const places = (els: DashElement[]) => Object.fromEntries(els.map((e) => [e.id, [e.x, e.y, e.w, e.h]]));

describe("shared-edge resize", () => {
  it("a side-by-side pair keeps its span when the shared edge moves", () => {
    const board = [el("a", 0, 0, 6, 2), el("b", 6, 0, 6, 2), el("c", 0, 2, 12, 1)];
    expect(places(resizeShared(board, "a", 8, 2))).toEqual({ a: [0, 0, 8, 2], b: [8, 0, 4, 2], c: [0, 2, 12, 1] });
    expect(places(resizeShared(board, "a", 4, 2))).toEqual({ a: [0, 0, 4, 2], b: [4, 0, 8, 2], c: [0, 2, 12, 1] });
  });

  it("a taller top widget takes rows from the widget below it, so the board keeps its length", () => {
    const board = [el("top", 0, 0, 12, 1), el("mid", 0, 1, 12, 2), el("end", 0, 3, 12, 1)];
    expect(places(resizeShared(board, "top", 12, 2))).toEqual({ top: [0, 0, 12, 2], mid: [0, 2, 12, 1], end: [0, 3, 12, 1] });
  });

  it("the resized widget keeps its place when its neighbour cannot take the difference", () => {
    const board = [el("top", 0, 0, 12, 2), el("mid", 0, 2, 12, 1), el("end", 0, 3, 12, 1)];
    expect(places(resizeShared(board, "top", 12, 3))).toEqual({ top: [0, 0, 12, 3], mid: [0, 3, 12, 1], end: [0, 4, 12, 1] });
  });

  it("a width no neighbour can match leaves the neighbour whole and moves it down", () => {
    const board = [el("a", 0, 0, 6, 1), el("b", 6, 0, 6, 1)];
    expect(places(resizeShared(board, "a", 3, 1))).toEqual({ a: [0, 0, 3, 1], b: [6, 0, 6, 1] });
    expect(places(resizeShared(board, "a", 12, 1))).toEqual({ a: [0, 0, 12, 1], b: [6, 1, 6, 1] });
  });

  it("a neighbour wider than the resized widget does not pair, so it never moves into a third widget", () => {
    const board = [el("a", 0, 0, 6, 2), el("b", 6, 0, 6, 2), el("c", 0, 2, 12, 1)];
    expect(places(resizeShared(board, "a", 6, 1))).toEqual({ a: [0, 0, 6, 1], b: [6, 0, 6, 2], c: [0, 2, 12, 1] });
  });

  it("Tall then back to Medium returns the board it started from", () => {
    const board = [el("top", 0, 0, 12, 2), el("l", 0, 2, 6, 1), el("r", 6, 2, 6, 1), el("end", 0, 3, 12, 2)];
    const tall = resizeShared(board, "top", 12, 3);
    expect(places(tall)).toEqual({ top: [0, 0, 12, 3], l: [0, 3, 6, 1], r: [6, 3, 6, 1], end: [0, 4, 12, 2] });
    expect(places(resizeShared(tall, "top", 12, 2))).toEqual(places(board));
  });

  it("a height-only drag on a widget the window draws narrower keeps its saved width", async () => {
    const { dropped, fit } = await import("../src/renderer/src/dash/layout");
    const board = [el("A", 0, 0, 12, 2), el("B", 0, 2, 12, 2), el("C", 0, 4, 12, 2), el("D", 0, 6, 12, 2)];
    const a = fit(board, 1600, 800).items.find((it) => it.i === "A")!;
    expect(a.w).toBeLessThan(12);
    const saved = dropped(board, { id: "A", w: a.w, h: a.h }, { w: a.w, h: 3 });
    expect(saved.find((e) => e.id === "A")).toMatchObject({ w: 12, h: 3 });
    expect(saved.find((e) => e.id === "A")!.keepWidth).toBeFalsy();
  });
});

describe("a corner drag", () => {
  it("draws while dragging the very board the drop saves, also on a board the window re-flows", async () => {
    const { dropped, fit } = await import("../src/renderer/src/dash/layout");
    const board = [el("A", 0, 0, 12, 2), el("B", 0, 2, 12, 2), el("C", 0, 4, 12, 2), el("D", 0, 6, 12, 2)];
    const shown = fit(board, 1600, 800).items;
    expect(shown.find((it) => it.i === "B")!.w).toBeLessThan(12);
    for (const w of [3, 4, 6, 8]) {
      const a0 = shown.find((it) => it.i === "A")!;
      const saved = dropped(board, { id: "A", w: a0.w, h: a0.h }, { w, h: a0.h });
      const preview = fit(saved, 1600, 800).items, after = fit(saved, 1600, 800).items;
      expect(after).toEqual(preview);
      expect(saved.every((e) => e.h >= 1 && e.h <= 3 && [3, 4, 6, 8, 12].includes(e.w))).toBe(true);
    }
  });

  it("a height-only drag on a widget the window draws narrower keeps its saved width", async () => {
    const { dropped, fit } = await import("../src/renderer/src/dash/layout");
    const board = [el("A", 0, 0, 12, 2), el("B", 0, 2, 12, 2), el("C", 0, 4, 12, 2), el("D", 0, 6, 12, 2)];
    const a = fit(board, 1600, 800).items.find((it) => it.i === "A")!;
    expect(a.w).toBeLessThan(12);
    const saved = dropped(board, { id: "A", w: a.w, h: a.h }, { w: a.w, h: 3 });
    expect(saved.find((e) => e.id === "A")).toMatchObject({ w: 12, h: 3 });
    expect(saved.find((e) => e.id === "A")!.keepWidth).toBeFalsy();
  });

  it("a width-only drag on a widget drawn stretched to the last row keeps its saved height", async () => {
    const { dropped } = await import("../src/renderer/src/dash/layout");
    const board = [el("A", 0, 0, 12, 2), el("B", 0, 2, 3, 2), el("C", 3, 2, 6, 1), el("D", 3, 3, 4, 2)];
    const saved = dropped(board, { id: "C", w: 6, h: 3 }, { w: 8, h: 3 });
    expect(saved.find((e) => e.id === "C")).toMatchObject({ w: 8, h: 1 });
    expect(saved.every((e) => e.h >= 1 && e.h <= 3)).toBe(true);
  });

  it("the release compaction, fed the item the preview drew, saves the pointer's size and the board the preview showed", async () => {
    const { dropped, fit, fitPx, previewStep } = await import("../src/renderer/src/dash/layout");
    const board = [{ ...el("A", 0, 0, 12, 2), keepWidth: true }, el("B", 0, 2, 3, 2), el("C", 3, 2, 6, 1), el("D", 3, 3, 4, 2)];
    const c = fit(board, 800, 1600).items.find((it) => it.i === "C")!;
    const r = { id: "C", w: c.w, h: c.h, now: { w: c.w, h: c.h } };
    const preview = previewStep(r, { w: 6, h: 2 * fitPx(board, 800, 1600).row }, board, 800, 1600);
    const drawnC = preview.find((it) => it.i === "C")!;
    previewStep(r, { w: drawnC.w, h: drawnC.h }, board, 800, 1600);
    expect(r.now).toEqual({ w: 6, h: 2 });
    const saved = dropped(board, r, r.now);
    expect(fitPx(saved, 800, 1600).items).toEqual(preview);
    expect(saved.find((e) => e.id === "C")!.h).toBe(2);
  });

});

describe("a widget that fits its content", () => {
  it("is drawn as tall as its content, and the widgets below move up and take the space", async () => {
    const { fitPx } = await import("../src/renderer/src/dash/layout");
    const board = [{ ...el("L", 0, 0, 12, 2), kind: "limits" as const }, el("B", 0, 2, 6, 1), el("C", 6, 2, 6, 1)];
    const plain = fitPx(board, 1400, 2000), fitted = fitPx(board, 1400, 2000, { L: 300 });
    const at = (f: typeof plain, id: string) => f.items.find((it) => it.i === id)!;
    expect(at(plain, "L").h).toBe(2 * plain.row);
    expect(at(fitted, "L").h).toBe(300 + GAP);
    expect(at(fitted, "B").y).toBe(300 + GAP);
    expect(at(fitted, "B").h).toBeGreaterThan(at(plain, "B").h);
    expect(fitted.scale).toBe(1);
    expect(fitted.height - GAP).toBeLessThanOrEqual(2000);
    expect(fitted.height - GAP).toBeGreaterThan(2000 - 3);
  });

  it("draws a board without one the same as before, in pixels", async () => {
    const { fit, fitPx } = await import("../src/renderer/src/dash/layout");
    const board = [el("A", 0, 0, 12, 2), el("B", 0, 2, 6, 1), el("C", 6, 2, 6, 1)];
    for (const [w, h] of [[1400, 900], [1400, 300], [700, 2000]]) {
      const rows = fit(board, w, h), px = fitPx(board, w, h);
      expect(px.scale).toBeCloseTo(rows.scale, 5);
      expect(px.row).toBe(rows.rowH + GAP);
      expect(px.items).toEqual(rows.items.map((it) => ({ ...it, y: it.y * px.row, h: it.h * px.row })));
    }
  });

  it("keeps the space when nothing below can move up into it", async () => {
    const { fitPx } = await import("../src/renderer/src/dash/layout");
    // B is too wide to move up beside C, so the space under L stays L's.
    const board = [{ ...el("L", 0, 0, 4, 2), kind: "limits" as const }, el("C", 4, 0, 8, 2), el("B", 0, 2, 12, 1)];
    expect(fitPx(board, 1400, 900, { L: 100 })).toEqual(fitPx(board, 1400, 900));
  });

  it("grows up to Tall to show every line while the board has room", async () => {
    const { fitPx } = await import("../src/renderer/src/dash/layout");
    const board = [{ ...el("L", 0, 0, 12, 1), kind: "limits" as const }, el("B", 0, 1, 12, 1)];
    const roomy = fitPx(board, 1400, 1400, { L: 400 });
    expect(roomy.items.find((it) => it.i === "L")!.h).toBe(400 + GAP);
    const huge = fitPx(board, 1400, 1400, { L: 5000 });
    expect(huge.items.find((it) => it.i === "L")!.h).toBe(3 * huge.row);
  });

  it("keeps its own height when growing would scale the board down", async () => {
    const { fitPx } = await import("../src/renderer/src/dash/layout");
    const board = [{ ...el("L", 0, 0, 12, 1), kind: "limits" as const }, el("B", 0, 1, 12, 2), el("C", 0, 3, 12, 2)];
    const f = fitPx(board, 1400, 820, { L: 5000 });
    expect(f.scale).toBe(fitPx(board, 1400, 820).scale);
    expect(f.items.find((it) => it.i === "L")!.h).toBe(f.row);
  });

  it("lets a scaled-down board stretch its other rows into the room the widget leaves", async () => {
    const { fitPx } = await import("../src/renderer/src/dash/layout");
    const board = [{ ...el("L", 0, 0, 12, 3), kind: "limits" as const }, el("B", 0, 3, 12, 2), el("C", 0, 5, 12, 2)];
    const plain = fitPx(board, 600, 600), fitted = fitPx(board, 600, 600, { L: 120 });
    expect(plain.scale).toBeLessThan(1);
    expect((fitted.height - GAP) * fitted.scale).toBeLessThanOrEqual(600 + 0.5);
    expect((fitted.height - GAP) * fitted.scale).toBeGreaterThan(600 - 3 * fitted.scale - 1);
    expect(fitted.items.find((it) => it.i === "B")!.h).toBeGreaterThan(plain.items.find((it) => it.i === "B")!.h);
  });

  it("saves a drop in the order it was drawn, even right under a short fitted widget", async () => {
    const { fitPx, rowsFromPx, settle } = await import("../src/renderer/src/dash/layout");
    const L = { ...el("L", 0, 2, 12, 2), kind: "limits" as const }, a = el("a", 0, 0, 12, 2), b = el("b", 0, 4, 12, 2);
    for (const [w, h] of [[2038, 1087], [1133, 1900]]) {
      // L dragged to the top: the grid hands over L at 0 and a just under it.
      const f = fitPx([a, L], w, h, { L: 120 });
      const saved = settle(rowsFromPx([a, L], [{ i: "L", x: 0, y: 0 }, { i: "a", x: 0, y: 136 }], f.row));
      expect(saved.find((e) => e.id === "L")!.y).toBe(0);
      expect(saved.find((e) => e.id === "a")!.y).toBe(2);
      // A board saved exactly as drawn keeps its order.
      const board = [a, b, { ...L, y: 0 }].map((e) => (e.id === "a" ? { ...e, y: 2 } : e));
      const drawn = fitPx(board, w, h, { L: 120 });
      const again = settle(rowsFromPx(board, drawn.items, drawn.row));
      expect(again.map((e) => [e.id, e.y]).sort()).toEqual([["L", 0], ["a", 2], ["b", 4]]);
    }
  });

  it("leaves a board drawn narrower than saved as it was when a widget is dropped where it is", async () => {
    const { fitPx, rowsFromPx, reading } = await import("../src/renderer/src/dash/layout");
    const { placeInOrder } = await import("../src/shared/dashboards");
    const board = [el("e4", 0, 0, 3, 1), el("e2", 3, 0, 3, 2), el("e3", 0, 2, 8, 3), el("e1", 0, 5, 6, 3), { ...el("e0", 8, 0, 4, 3), kind: "limits" as const }];
    const need = { e0: 296 };
    const before = fitPx(board, 2038, 1087, need);
    const moved = rowsFromPx(board, before.items, before.row);
    const after = fitPx(placeInOrder(reading(moved)), 2038, 1087, need);
    expect(after.items.slice().sort((a, b) => a.i.localeCompare(b.i))).toEqual(before.items.slice().sort((a, b) => a.i.localeCompare(b.i)));
  });
});
