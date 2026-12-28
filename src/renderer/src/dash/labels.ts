// Pure label placement for the charts, kept apart from charts.tsx so it can be tested without a window.
/** A tick label centred on a point near the edge would be cut by the chart's edge; anchor it inward instead. */
export const edgeAnchor = (x: number, w: number, room = 28): "start" | "middle" | "end" => (x < room ? "start" : x > w - room ? "end" : "middle");

/** Label centres pushed apart to at least `gap` px, kept inside 0..H, in their original order. */
export function spread(ys: number[], gap: number, H: number): number[] {
  const out = ys.slice();
  for (let k = 1; k < out.length; k++) out[k] = Math.max(out[k], out[k - 1] + gap);
  const over = out.length ? out[out.length - 1] - (H - gap / 2) : 0;
  if (over > 0) { out[out.length - 1] -= over; for (let k = out.length - 2; k >= 0; k--) out[k] = Math.min(out[k], out[k + 1] - gap); }
  return out.map((y) => Math.max(gap / 2, y));
}


/** Zero up to the first round step past `max`, with about `want` steps between: 0, 2M, 4M, 6M. */
export function niceTicks(max: number, want: number): number[] {
  if (!(max > 0)) return [0, 1];
  const raw = max / Math.max(1, Math.min(4, want)), ten = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map((x) => x * ten).find((x) => x >= raw * 0.999)!;
  return Array.from({ length: Math.ceil((max / step) * 0.999) + 1 }, (_, i) => i * step);
}

type Pt = (b: number, v: number) => [number, number];
/** Runs of consecutive buckets that have a value: a null bucket (nothing priced or reported) breaks the line. */
function runs(vals: (number | null)[], pt: Pt): [number, number][][] {
  const out: [number, number][][] = [[]];
  vals.forEach((v, b) => { if (v == null) { if (out[out.length - 1].length) out.push([]); } else out[out.length - 1].push(pt(b, v)); });
  return out.filter((r) => r.length);
}
const line = (pts: [number, number][]) => pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
export const gapLine = (vals: (number | null)[], pt: Pt) => runs(vals, pt).map(line).join(" ");
/** A small trend as bars: a bucket with nothing priced is a 6 px stub to hatch, and a measured zero draws nothing. */
export function sparkBars(vals: (number | null)[], w: number, h: number): { x: number; w: number; h: number; unpriced: boolean }[] {
  const max = Math.max(1e-9, ...vals.map((v) => v ?? 0)), step = w / vals.length, gap = step > 4 ? 1.5 : 0;
  return vals.flatMap((v, i) => (v === 0 ? [] : [{ x: i * step, w: Math.max(1, step - gap), h: v == null ? Math.min(6, h) : (v / max) * (h - 2), unpriced: v == null }]));
}
