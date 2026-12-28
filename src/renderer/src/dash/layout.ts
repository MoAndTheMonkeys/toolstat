// Board layout on react-grid-layout. Pure rules: what is drawn from
// the saved places, and how big, so a dashboard never scrolls at any window size.
import { verticalCompactor, type LayoutItem } from "react-grid-layout/core";
import { placeInOrder, WIDTHS, type DashElement } from "@shared/dashboards";

export const COLS = 12;
export const GAP = 16;
// A board too long for the window keeps rows of this height and scales down whole, so its shape holds
// (a Totals tile cut its numbers off at 112 px rows).
export const ROW = 150;

export type Item = Pick<LayoutItem, "i" | "x" | "y" | "w" | "h">;
const byReading = (a: { x: number; y: number }, b: { x: number; y: number }) => a.y - b.y || a.x - b.x;

/** The narrowest width that keeps a widget readable (300 px) at this column width, so portrait and small windows stay clear. */
export const fitWidth = (w: number, colPx: number): number => {
  const need = Math.ceil(300 / Math.max(1, colPx));
  return WIDTHS.find((x) => x >= Math.max(w, need)) ?? 12;
};

/** Nearest allowed width that still fits right of column x; the corner drag snaps to it. */
export const snapWidth = (w: number, x: number): number => {
  const ok = WIDTHS.filter((s) => s <= COLS - x);
  const pool = ok.length ? ok : [WIDTHS[0]];
  return pool.reduce((best, s) => (Math.abs(s - w) < Math.abs(best - w) ? s : best), pool[0]);
};

/** Widgets in reading order: top to bottom, then left to right. */
export const reading = <T extends { x: number; y: number }>(els: T[]): T[] => els.slice().sort(byReading);

/**
 * What is drawn. Normally the saved places, compacted upward. A width cap (a wide window showing 2, 3 or 4 charts
 * per row) narrows widgets not sized by hand, and widths too narrow to read are widened; either way the board is
 * re-flowed with pack() in reading order, because the compactor only moves widgets up, never sideways. Display only:
 * saved widths and places are untouched.
 */
export function display(els: DashElement[], colPx: number, cap = 12): Item[] {
  const items = els.map((e) => ({ i: e.id, x: e.x, y: e.y, h: e.h, w: fitWidth(e.keepWidth ? e.w : Math.min(e.w, e.kind === "kpis" ? Math.max(cap, 8) : cap), colPx) }));
  if (items.some((it, k) => it.w !== els[k].w)) return placeInOrder(reading(items));
  return verticalCompactor.compact(items, COLS).map(({ i, x, y, w, h }) => ({ i, x, y, w, h }));
}

export interface Fit { W: number; scale: number; rowH: number; rows: number; items: Item[] }

/**
 * The no-scroll rule: the board always fits the box. With spare height, rows stretch to fill it. A board too tall keeps
 * ROW-high rows and scales down whole; it is then also tried laid out wider (box width / scale), so the scaled board
 * spans the window instead of leaving side gutters; the largest scale wins. Then 2, 3 or 4 charts per row win when
 * they draw everything at least 10% larger, so a nearly fitting board is not squeezed into narrow widgets for a few percent.
 * The scale never exceeds what fits both width and height, so nothing is cut or scrolled.
 */
export function fit(els: DashElement[], boxW: number, boxH: number): Fit {
  const p = plan(els, boxW, boxH);
  return { ...p, items: fillDown(p.items, p.rows) };
}

function plan(els: DashElement[], boxW: number, boxH: number): Fit {
  const at = (W: number, cap = 12) => {
    const items = display(els, (W - (COLS - 1) * GAP) / COLS, cap);
    const rows = Math.max(1, ...items.map((it) => it.y + it.h));
    const hs = Math.min(1, boxH / (rows * ROW + (rows - 1) * GAP)); // the scale the height alone allows
    return { W, items, rows, hs, scale: Math.min(hs, boxW / W) };
  };
  const widest = (cap: number) => {
    let best = at(boxW, cap);
    for (let k = 0, cand = best; k < 4 && cand.hs < 1; k++) {
      cand = at(boxW / Math.max(0.1, cand.hs), cap);
      // A tie still wins: same scale, but the wider layout spans the window instead of a narrow centred column.
      if (cand.scale >= best.scale) best = cand;
    }
    return best;
  };
  let best = widest(12);
  for (const cap of [6, 4, 3]) if (best.scale < 1) { const cand = widest(cap); if (cand.scale > best.scale * 1.1) best = cand; }
  const scale = Math.max(0.1, best.scale);
  const rowH = scale < 1 ? ROW : Math.max(ROW, Math.floor((boxH - (best.rows - 1) * GAP) / best.rows));
  return { W: best.W, scale, rowH, rows: best.rows, items: best.items };
}

export interface PxFit { W: number; scale: number; /** One row's height plus the gap under it. */ row: number; height: number; items: Item[] }

/**
 * fit() drawn in pixels, for a grid with 1 px rows and the vertical gap inside each item (`row` includes it). Each
 * widget in `need` (its content height) is drawn as tall as its content, from its own height up to Tall while the
 * board has room, and the widgets below move up;
 * the other rows stretch to fill the box, or the board scales down whole when it is too tall, as in fit(). Display
 * only: saved heights stay whole rows.
 */
export function fitPx(els: DashElement[], boxW: number, boxH: number, need: Record<string, number> = {}): PxFit {
  const p = plan(els, boxW, boxH);
  const place = (r: number, grow: boolean) => {
    const row = r + GAP;
    const h = (it: Item) => (need[it.i] ? Math.min((grow ? 3 : it.h) * row, Math.ceil(need[it.i]) + GAP) : it.h * row);
    const items = verticalCompactor.compact(p.items.map((it) => ({ ...it, y: it.y * row, h: h(it) })), COLS).map(({ i, x, y, w, h }) => ({ i, x, y, w, h }));
    return { row, items, height: Math.max(row, ...items.map((it) => it.y + it.h)) };
  };
  const scaleOf = (height: number) => Math.max(0.1, Math.min(1, boxW / p.W, boxH / (height - GAP)));
  // Growing up to Tall to show every line is allowed only while the board still fits without scaling down further.
  const kept = place(ROW, false), grown = place(ROW, true);
  const grow = Object.keys(need).length > 0 && scaleOf(grown.height) >= scaleOf(kept.height);
  let at = grow ? grown : kept;
  const scale = scaleOf(at.height);
  // A board scaled down keeps ROW-high rows as in fit(), unless a fitted widget left room: then its rows stretch into it.
  if (scale >= 1 || Object.keys(need).length) {
    const room = boxH / scale;
    let lo = ROW, hi = Math.max(ROW, Math.ceil(room));
    while (hi - lo > 1) { const mid = Math.floor((lo + hi) / 2); if (place(mid, grow).height - GAP <= room) lo = mid; else hi = mid; }
    at = place(lo, grow);
  }
  // Space no widget below could move into stays the fitted widget's: a hole beside the board is no better than one inside it.
  const items = at.items.map((it) => {
    if (!need[it.i]) return it;
    const under = at.items.filter((o) => o !== it && o.y >= it.y + it.h && o.x < it.x + it.w && it.x < o.x + o.w);
    return under.length ? { ...it, h: Math.min(...under.map((o) => o.y)) - it.y } : it;
  });
  return { W: p.W, scale, row: at.row, height: at.height, items: fillDown(items, at.height) };
}

/**
 * Saved rows from a board drawn by fitPx: each widget takes its saved height in pixels, the board is compacted in the
 * drawn order, and the tops become rows. Dividing a drawn top by the row height would round a widget under a short
 * fitted widget up into its row.
 */
export function rowsFromPx(els: DashElement[], drawn: readonly { i: string; x: number; y: number; w?: number }[], row: number): DashElement[] {
  const at = new Map(drawn.map((n) => [n.i, n]));
  // Drawn widths, which a wide window may narrow: saved widths at drawn places would overlap and reshuffle the board.
  const items = els.map((e) => { const n = at.get(e.id); return { i: e.id, x: n?.x ?? e.x, y: n ? n.y : e.y * row, w: n?.w ?? e.w, h: e.h * row }; });
  const placed = new Map(verticalCompactor.compact(items, COLS).map((it) => [it.i, it]));
  return els.map((e) => { const p = placed.get(e.id)!; return { ...e, x: p.x, y: Math.round(p.y / row) }; });
}

/**
 * A widget with nothing below it in its columns is drawn down to the board's last row, so a shorter column leaves
 * no empty hole at the bottom. Display only: the saved height is untouched, and the row count does not change.
 */
export function fillDown(items: Item[], rows: number): Item[] {
  return items.map((it) => {
    const below = items.some((o) => o !== it && o.y >= it.y + it.h && o.x < it.x + it.w && it.x < o.x + o.w);
    return below ? it : { ...it, h: rows - it.y };
  });
}

/**
 * Saved places after a change: kept inside 12 columns, overlaps pushed down and gaps closed upward the way the grid
 * draws them, in reading order so the keyboard follows the board.
 */
export function settle(els: DashElement[]): DashElement[] {
  const items = els.map((e) => ({ i: e.id, x: Math.max(0, Math.min(e.x, COLS - e.w)), y: Math.max(0, e.y), w: e.w, h: e.h }));
  const at = new Map(verticalCompactor.compact(items, COLS).map((it) => [it.i, it]));
  return reading(els.map((e) => ({ ...e, x: at.get(e.id)!.x, y: at.get(e.id)!.y })));
}

/** First free spot for a new widget, scanning rows top to bottom, so an added widget fills a hole before growing the board. */
export function firstFree(els: { x: number; y: number; w: number; h: number }[], w: number, h: number): { x: number; y: number } {
  const hit = (x: number, y: number) => els.some((it) => x < it.x + it.w && it.x < x + w && y < it.y + it.h && it.y < y + h);
  for (let y = 0; ; y++) for (let x = 0; x + w <= COLS; x++) if (!hit(x, y)) return { x, y };
}

/** Keyboard move: swap with the neighbour in reading order, then lay the board out again in that order. */
export function moveBy(els: DashElement[], id: string, by: -1 | 1): DashElement[] {
  const order = reading(els);
  const k = order.findIndex((e) => e.id === id), j = k + by;
  if (k < 0 || j < 0 || j >= order.length) return els;
  [order[k], order[j]] = [order[j], order[k]];
  return placeInOrder(order);
}

const overlaps = (a0: number, a1: number, b0: number, b1: number) => a0 < b1 && b0 < a1;

type Box = { x: number; y: number; w: number; h: number };

/**
 * Resize one widget the way Windows snaps two windows: a widget that shares the moved edge takes the difference, so
 * the pair keeps its span and nothing else on the board moves. The right edge pairs with widgets starting there within
 * the same rows; a taller widget takes rows from widgets starting at its bottom edge within the same columns, while a
 * shorter one leaves them their height and the board closes the gap. When no neighbour can take the difference (it
 * would leave the allowed widths or heights), only the resized widget changes and neighbours move down when settled.
 */
export function shareEdges<T extends Box>(els: T[], el: T, w: number, h: number): T[] {
  const dw = w - el.w, dh = h - el.h;
  // A neighbour reaching past the resized widget's span would move into a third widget, so only one inside it pairs.
  const right = dw ? els.filter((o) => o.x === el.x + el.w && overlaps(o.y, o.y + o.h, el.y, el.y + el.h)) : [];
  const below = dh > 0 ? els.filter((o) => o.y === el.y + el.h && overlaps(o.x, o.x + o.w, el.x, el.x + el.w)) : [];
  const widthOk = right.length > 0 && right.every((o) => (WIDTHS as number[]).includes(o.w - dw) && o.y >= el.y && o.y + o.h <= el.y + el.h);
  const heightOk = below.length > 0 && below.every((o) => o.h - dh >= 1 && o.x >= el.x && o.x + o.w <= el.x + el.w);
  return els.map((o) => {
    if (o === el) return { ...o, w, h };
    let n = o;
    if (widthOk && right.includes(o)) n = { ...n, x: n.x + dw, w: n.w - dw };
    if (heightOk && below.includes(o)) n = { ...n, y: n.y + dh, h: n.h - dh };
    return n;
  });
}

/** shareEdges on saved places, then settled, with each widget's full-width flag kept in step. */
export function resizeShared(els: DashElement[], id: string, w: number, h: number): DashElement[] {
  const el = els.find((e) => e.id === id);
  if (!el) return els;
  return settle(shareEdges(els, el, w, h).map((e) => ({ ...e, wide: e.w === 12 })));
}


/**
 * Saved places after a corner drag from the drawn size `start` to `now`, the board the drag previews and the drop saves:
 * the shared edge goes to the neighbour (resizeShared). A width or height the drag did not change keeps its saved value,
 * since the window may draw a widget narrower or stretched to the last row; a width changed by hand is kept on wide
 * windows (keepWidth).
 */
export function dropped(els: DashElement[], start: { id: string; w: number; h: number }, now: { w: number; h: number }): DashElement[] {
  const saved = els.find((e) => e.id === start.id);
  if (!saved) return els;
  const byHand = now.w !== start.w;
  const h = now.h === start.h ? saved.h : Math.min(3, Math.max(1, now.h));
  return resizeShared(els.map((e) => (e === saved && byHand ? { ...e, keepWidth: true } : e)), saved.id, byHand ? now.w : saved.w, h);
}

/** A corner drag in progress: the drawn size it started from, the pointer's latest size, and what the preview drew. */
export interface Resizing { id: string; w: number; h: number; now: { w: number; h: number }; drawn?: { w: number; h: number } }

/**
 * One step of the drag preview: the board the drop would save, drawn the way the page draws it. `moving` is the dragged
 * item as the grid hands it over, in pixels; on release the grid compacts once more with the item this step drew, which is not a
 * new pointer size, so `r.now` keeps the last one.
 */
export function previewStep(r: Resizing, moving: { w: number; h: number }, els: DashElement[], boxW: number, boxH: number, need: Record<string, number> = {}): Item[] {
  if (!r.drawn || moving.w !== r.drawn.w || moving.h !== r.drawn.h) r.now = { w: moving.w, h: Math.max(1, Math.round(moving.h / fitPx(els, boxW, boxH, need).row)) };
  const items = fitPx(dropped(els, r, r.now), boxW, boxH, need).items;
  const mine = items.find((it) => it.i === r.id);
  r.drawn = mine ? { w: mine.w, h: mine.h } : undefined;
  return items;
}
