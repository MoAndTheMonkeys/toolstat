// The dashboard's chart forms, drawn as plain SVG. Each answers one question (see shared/dashboards.ts) and draws one
// conserved measure on a linear scale. Every chart fills its widget, whatever its size. Hover shows exact values;
// clicking a series narrows the dashboard to it. "Hide names" leaves colours only.
import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { DuelAvg, ElementMeasure, GroupDim, HeatCells } from "@shared/dashboards";
import { duelView, foldParts, type Burn, type CostMix, type Duel, type DuelMark, type Flow, type FlowNode, type HeatSet, type Part, type TableRow, type Totals } from "@shared/dashdata";
import { fmtClock, fmtCount, fmtDayShort, fmtTokens, fmtUSD, OTHER, UNATTRIBUTED, type Period } from "@shared/query";
import type { DashRange } from "@shared/types";
import { ProjectIcon } from "../icons";
import { clip, clipAll, edgeAnchor, gapLine, isolate, niceTicks, sparkBars, spread, textPx, tipPlace } from "./labels";
import { cellText, costComparable, noteText, responses, unpricedOnly } from "./unpriced";

export type Namer = (g: GroupDim, key: string) => string;
export type Colorer = (g: GroupDim, key: string) => string;
export type Pick = (g: GroupDim, key: string) => void;
/** What every series chart receives besides its data. */
export interface Look { g: GroupDim; name: Namer; color: Colorer; pick: Pick; hide: boolean }

export const fmtMeasure = (m: ElementMeasure, v: number) => (m === "cost" ? fmtUSD(v) : fmtTokens(v));
const pct = (v: number) => `${Math.round(v * 100)}%`;
/** A share to a tenth, never rounded away to nothing or up to everything: <0.1%, 2.6%, >99.9%. */
const tenths = (v: number) => (v > 0 && v < 0.0005 ? "<0.1%" : v > 0.9995 && v < 1 ? ">99.9%" : `${(v * 100).toFixed(1)}%`);
/** The same, whole where a tenth says no more: 0.4%, 2.6%, 13%, 99.7%. */
const ratio = (v: number) => ((v > 0 && v < 0.1) || (v >= 0.995 && v < 1) ? tenths(v) : pct(v));
const real = (k: string) => k !== OTHER && k !== UNATTRIBUTED;

const UNPRICED_HATCH = "repeating-linear-gradient(135deg, var(--muted) 0 1.5px, transparent 1.5px 4px)";
function useUnpricedHatch() {
  const id = `uh${useId().replace(/[^\w-]/g, "")}`;
  return { fill: `url(#${id})`, defs: <defs><pattern id={id} width={4} height={4} patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width={1.5} height={4} fill="var(--muted)" /></pattern></defs> };
}
const whollyUnpriced = (keys: string[], vals: (number | null)[][], unpriced?: number[][]) =>
  new Set(keys.filter((_, i) => unpriced?.[i].some((n) => n > 0) && vals[i].every((v) => !v)));

/** Size of a box, kept current as the window, the widget or the layout changes. */
export function useBox(): [React.RefObject<HTMLDivElement | null>, { w: number; h: number }] {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Layout size, not screen size: a scaled-down dashboard draws its charts at full size and shrinks them whole.
    const read = () => setBox((b) => (b.w === el.clientWidth && b.h === el.clientHeight ? b : { w: el.clientWidth, h: el.clientHeight }));
    const ro = new ResizeObserver(read);
    ro.observe(el);
    read();
    return () => ro.disconnect();
  }, []);
  return [ref, box];
}

interface Tip { x: number; y: number; body: ReactNode }
function useTip() {
  const [tip, setTip] = useState<Tip | null>(null);
  const show = (e: React.PointerEvent, body: ReactNode) => setTip({ x: e.clientX, y: e.clientY, body });
  // On the page itself: inside a scaled-down dashboard a fixed tooltip would be scaled and moved too.
  const node = tip && createPortal(<div className="ctip" role="tooltip" style={tipPlace(tip.x, tip.y, window.innerWidth, window.innerHeight)}>{tip.body}</div>, document.body);
  return { show, hide: () => setTip(null), node };
}

/** An axis label: whole dollars without cents, and smaller steps in full, so no two lines read the same: $25, $2.50, $0.005. */
const fmtAxis = (v: number, fmt: (v: number) => string) => { const t = fmt(v); return t.includes("$") ? `$${v.toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 6 })}` : t; };

const hourly = (range: DashRange) => range === "24h" || range === "7d" || range === "today" || range === "week";
const bucketText = (P: Period, i: number, range: DashRange) => `${fmtDayShort(P.buckets[i].t)}${hourly(range) ? ` ${fmtClock(P.buckets[i].t)}` : ""}`;

function xTicks(P: Period, range: DashRange, n: number): { i: number; label: string }[] {
  const out: { i: number; label: string }[] = [];
  const len = P.buckets.length;
  if (!len) return out;
  const oneDay = range === "24h" || range === "today";
  if (hourly(range) && !oneDay) {
    P.buckets.forEach((b, i) => { const label = fmtDayShort(b.t); if (out.at(-1)?.label !== label) out.push({ i, label }); });
    if (out.length <= n) return out;
    const step = Math.ceil(out.length / n);
    return out.filter((_, j) => j % step === 0);
  }
  const step = Math.max(1, Math.ceil(len / n));
  for (let i = 0; i < len; i += step) out.push({ i, label: oneDay ? fmtClock(P.buckets[i].t) : fmtDayShort(P.buckets[i].t) });
  return out;
}
/** An SVG label that acts like a button, for a mouse and for a keyboard; plain text when there is nothing to do. */
const press = (label: string, act?: () => void) => act && { role: "button", tabIndex: 0, "aria-label": label, onClick: act, onKeyDown: (e: React.KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); act(); } } };
/** A chart's spoken name with its figures, which a screen reader cannot get by pointing. */
const spoken = (what: string, figures: string[]) => `${what}. ${figures.join(", ")}.`;
const hourName = (h: number) => `${h % 12 || 12} ${h < 12 ? "AM" : "PM"}`;

function Legend({ keys, look, hidden, toggle, unpriced }: { keys: string[]; look: Look; hidden?: Set<string>; toggle?: (k: string) => void; unpriced?: Set<string> }) {
  const { g, name, color, pick } = look;
  if (look.hide) return null;
  return (
    <div className="clegend">
      {keys.map((k) => (
        <span key={k} className={`lchip ${hidden?.has(k) ? "off" : ""}`}>
          <button className="lsw" style={{ background: unpriced?.has(k) ? UNPRICED_HATCH : color(g, k) }} aria-pressed={!hidden?.has(k)} aria-label={`${hidden?.has(k) ? "Show" : "Hide"} ${name(g, k)}`} onClick={() => toggle?.(k)} disabled={!toggle} />
          {real(k) ? <button className="lname" title={`Narrow this dashboard to ${name(g, k)}`} onClick={() => pick(g, k)}>{g === "project" && <ProjectIcon path={k} name={name(g, k)} color={color(g, k)} />}{name(g, k)}</button> : <span>{name(g, k)}</span>}
          {unpriced?.has(k) && <span className="faint">Unpriced</span>}
        </span>
      ))}
    </div>
  );
}
const useHidden = () => {
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  return { hidden, toggle: (k: string) => setHidden((h) => { const n = new Set(h); if (n.has(k)) n.delete(k); else n.add(k); return n; }) };
};

// ------------------------------------------------------------------ bars over time

export interface TimeData { P: Period; range: DashRange; keys: string[]; vals: (number | null)[][]; unpriced?: number[][]; down?: number[][] }

/** Hours joined into steps of a local day until one bar is wide enough to see; `at` is each step's first bucket. */
export function joinHours({ P, range, vals, unpriced, down }: TimeData, width: number) {
  const n = P.buckets.length, k = !hourly(range) || n <= 25 ? 1 : [1, 2, 3, 6, 12].find((x) => (width / n) * x >= 7) ?? 24;
  const step = (i: number) => { const d = new Date(P.buckets[i].t); return `${d.getMonth()}/${d.getDate()}/${Math.floor(d.getHours() / k)}`; };
  const at = P.buckets.flatMap((_, i) => (k === 1 || !i || step(i) !== step(i - 1) ? [i] : []));
  const join = <T,>(row: T[], sum: (part: T[]) => T) => at.map((i, j) => sum(row.slice(i, at[j + 1] ?? n)));
  const add = (part: number[]) => part.reduce((a, v) => a + v, 0);
  return {
    k, at, unpriced: unpriced?.map((row) => join(row, add)), down: down?.map((row) => join(row, add)),
    vals: vals.map((row) => join(row, (part) => part.reduce<number>((a, v) => a + (v ?? 0), 0) || (part.includes(null) ? null : 0))),
  };
}

/** Stacked bars per hour or day; as shares of each bar's whole; or read above the line and written (`down`) below it on the same scale. */
export function TimeChart({ data, share, fmt, look, aria }: { data: TimeData; share?: boolean; fmt: (v: number) => string; look: Look; aria: string }) {
  const [ref, { w, h: H }] = useBox();
  const { hidden, toggle } = useHidden();
  const [hover, setHover] = useState<number | null>(null);
  const tip = useTip();
  const hatch = useUnpricedHatch();
  const { P, range, keys } = data, { g, name, color } = look;
  const whole = whollyUnpriced(keys, data.vals, data.unpriced), anyUn = !!data.unpriced?.some((row) => row.some((x) => x > 0));
  const padL = 40, padR = 4, padT = 8, padB = 18 + (anyUn ? 8 : 0), plotW = Math.max(10, w - padL - padR);
  const D = useMemo(() => joinHours(data, plotW), [data, plotW]);
  const n = D.at.length, slot = plotW / Math.max(1, n), barW = Math.max(1, Math.min(slot * 0.78, 40));
  const vis = keys.map((k, i) => ({ k, i })).filter(({ k }) => !hidden.has(k));
  const sum = (rows: (number | null)[][] | undefined, b: number) => vis.reduce((a, { i }) => a + (rows?.[i][b] ?? 0), 0);
  const ups = D.at.map((_, b) => sum(D.vals, b)), downs = D.at.map((_, b) => sum(D.down, b)), un = D.at.map((_, b) => sum(D.unpriced, b));
  const low = Math.max(0, ...downs), captions = !!D.down && H >= 130;
  const plotH = Math.max(10, H - padT - padB - (captions ? 28 : 0)), y0 = padT + (captions ? 14 : 0);
  const ticks = share ? (plotH >= 60 ? [0, 0.5, 1] : [0, 1]) : niceTicks(Math.max(...ups, 0), Math.floor((plotH * (ups.length ? 1 : 0)) / 34));
  const top = ticks[ticks.length - 1], Y = (v: number) => y0 + ((top - v) / (top + low)) * plotH;
  const X = (b: number) => padL + (b + 0.5) * slot;
  const shares = share ? ups.map((t) => (v: number) => v / t) : null;
  const text = (b: number) => {
    const i = D.at[b], h = new Date(P.buckets[i].t).getHours();
    return `${D.k === 1 ? bucketText(P, i, range) : D.k === 24 ? fmtDayShort(P.buckets[i].t) : `${fmtDayShort(P.buckets[i].t)}, ${hourName(h)} to ${hourName((Math.floor(h / D.k) + 1) * D.k % 24)}`}${b === n - 1 ? " · so far" : ""}`;
  };
  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect(), b = Math.max(0, Math.min(n - 1, Math.floor(((e.clientX - box.left) * (w / (box.width || w)) - padL) / slot)));
    setHover(b);
    tip.show(e, <>
      <div className="tt">{text(b)}</div>
      {vis.map(({ k, i }) => {
        const v = D.vals[i][b], left = D.unpriced?.[i][b] ?? 0, said = whole.has(k) && !left ? "None" : cellText(v, left, fmt);
        return <div key={k} className="tr"><i style={{ background: whole.has(k) ? UNPRICED_HATCH : color(g, k) }} />{name(g, k)}<b>{D.down ? `${said} read · ${fmt(D.down[i][b])} written` : shares && v ? `${ratio(shares[b](v))} · ${said}` : said}</b></div>;
      })}
      {D.down ? ups[b] > 0 && <div className="tr">Written<b>{ratio(downs[b] / ups[b])} of read</b></div> : vis.length > 1 && <div className="tr">All<b>{cellText(ups[b] || !un[b] ? ups[b] : null, un[b], fmt)}</b></div>}
    </>);
  };
  /** One bar's segments, stacked away from the zero line, with a hairline of the panel between them. */
  const stack = (rows: (number | null)[][], b: number, dir: 1 | -1) => {
    let acc = 0;
    return vis.map(({ k, i }) => {
      const v = dir > 0 && shares ? (rows[i][b] ? shares[b](rows[i][b]!) : 0) : rows[i][b] ?? 0;
      if (!v) return null;
      const a = Y(acc * dir), z = Y((acc + v) * dir), h = Math.abs(z - a);
      acc += v;
      return <rect key={k} x={X(b) - barW / 2} y={Math.min(a, z)} width={barW} height={Math.max(1, h > 3 ? h - 1 : h)} rx={Math.min(2, barW / 4)} fill={color(g, k)} opacity={dir < 0 ? 0.6 : undefined} />;
    });
  };
  const read = ups.reduce((a, v) => a + v, 0), written = downs.reduce((a, v) => a + v, 0);
  const sumOf = (row?: (number | null)[]) => (row ?? []).reduce<number>((a, v) => a + (v ?? 0), 0);
  const figures = vis.map(({ k, i }) => { const v = sumOf(D.vals[i]), left = sumOf(D.unpriced?.[i]); return `${name(g, k)} ${D.down ? `${fmt(v)} read and ${fmt(sumOf(D.down[i]))} written` : share && v ? ratio(v / read) : cellText(whole.has(k) ? null : v, left, fmt)}`; });
  return (
    <div className="chart">
      <div className="plot" ref={ref}>
        {w > 0 && H > 0 && n > 0 && (
          <svg width={w} height={H} onPointerMove={onMove} onPointerLeave={() => { setHover(null); tip.hide(); }} role="img" aria-label={spoken(aria, figures)}>
            {anyUn && hatch.defs}
            {hover != null && <rect className="hoverband" x={padL + hover * slot} y={y0} width={slot} height={plotH} />}
            {ticks.map((t) => <g key={t}><line className={t ? "grid" : "axis"} x1={padL} x2={w - padR} y1={Y(t)} y2={Y(t)} /><text className="tick" x={padL - 5} y={Y(t) + 4} textAnchor="end">{share ? pct(t) : t ? fmtAxis(t, fmt) : "0"}</text></g>)}
            {D.at.map((_, b) => <g key={b}>{stack(D.vals, b, 1)}{D.down && stack(D.down, b, -1)}</g>)}
            {un.map((x, b) => (x ? <rect key={b} x={X(b) - Math.max(3, slot * 0.4)} y={y0 + plotH + 3} width={Math.max(6, slot * 0.8)} height={6} rx={1.5} fill={hatch.fill} /> : null))}
            {captions && <><text className="tick" x={padL} y={y0 - 6}>Read</text><text className="tick" x={padL} y={y0 + plotH + 12}>{`Written, on the same scale · peak ${fmt(low)}${read ? ` · ${ratio(written / read)} of read` : ""}`}</text></>}
            {xTicks(P, range, Math.max(2, Math.floor(plotW / 100))).map((t) => { const b = D.at.findLastIndex((i) => i <= t.i); return <text key={t.i} className="tick" x={X(b)} y={H - 4} textAnchor={edgeAnchor(X(b), w)}>{t.label}</text>; })}
          </svg>
        )}
      </div>
      <Legend keys={keys} look={look} hidden={hidden} toggle={toggle} unpriced={whole} />
      {tip.node}
    </div>
  );
}

// ------------------------------------------------------------------ week × hour heatmap

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export function HeatmapChart({ grid, unpriced, max, keys, parts, cells, m, look }: HeatSet & { cells: HeatCells; m: ElementMeasure; look: Look }) {
  const [ref, { w, h: H }] = useBox();
  const tip = useTip();
  const hatch = useUnpricedHatch();
  const { hidden, toggle } = useHidden();
  const { g, name, color } = look;
  const labW = 30, gap = H < 110 ? 2 : 3, cw = Math.max(4, (w - labW - 23 * gap) / 24), ch = Math.max(3, (H - 16 - 7 * gap) / 7);
  const shown = keys.map((k, i) => ({ k, i })).filter(({ k }) => !hidden.has(k));
  const whole = new Set(keys.filter((_, i) => parts[i].some((row) => row.includes(null)) && parts[i].every((row) => row.every((v) => !v))));
  const busiest = max ? grid.flatMap((row, r) => row.flatMap((v, c) => (v === max ? [`Busiest: ${DAYS[r]} ${hourName(c)}, ${fmtMeasure(m, v)}`] : []))).slice(0, 1) : [m === "cost" ? "Nothing priced" : "Nothing recorded"];
  const cell = (r: number, c: number) => {
    const v = grid[r][c], left = unpriced[r][c], f = max && v ? Math.sqrt(v / max) : 0;
    const box = { x: labW + c * (cw + gap), y: r * (ch + gap), width: cw, height: ch, rx: Math.min(4, cw / 3, ch / 3) };
    const mix = shown.flatMap(({ k, i }) => { const pv = parts[i][r][c]; return pv ? [{ k, v: pv }] : []; }), sum = mix.reduce((a, p) => a + p.v, 0);
    const big = mix.slice().sort((a, b) => b.v - a.v), top = big.slice(0, 4), rmax = Math.max(1.5, Math.min(ch / 2 - 2, (cw - 4) / (2 * top.length)));
    const show = (e: React.PointerEvent) => tip.show(e, <><div className="tt">{DAYS[r]} {hourName(c)}</div><div className="tr">Recorded<b>{v || left ? cellText(v, left, (x) => fmtMeasure(m, x)) : "None"}</b></div>
      {cells !== "shade" && big.map((p) => <div key={p.k} className="tr"><i style={{ background: color(g, p.k) }} />{name(g, p.k)}<b>{fmtMeasure(m, p.v)}</b></div>)}</>);
    let acc = 0;
    return (
      <g key={c} className="hcell" onPointerMove={show} onPointerLeave={tip.hide}>
        {v == null ? <rect {...box} fill={hatch.fill} />
          : !v || (cells !== "shade" && !sum) ? <rect {...box} className="zero" />
          : cells === "shade" ? <rect {...box} fill="var(--accent)" fillOpacity={0.12 + 0.88 * f} />
          // Up to 4 dots, the largest share first; a dot's area follows its share, the cell's shade the total.
          : cells === "dots" ? <><rect {...box} fill="var(--text)" fillOpacity={0.04 + 0.2 * f} />{top.map((p, j) => <circle key={p.k} cx={box.x + (cw / top.length) * (j + 0.5)} cy={box.y + ch / 2} r={Math.max(1.5, rmax * Math.sqrt(p.v / sum))} fill={color(g, p.k)} fillOpacity={0.45 + 0.55 * f} />)}</>
          // Each series is a band from the bottom, as tall as its share of the hour; stronger cells hold more.
          : mix.map((p) => { const h = (ch * p.v) / sum; acc += h; return <rect key={p.k} {...box} y={box.y + ch - acc} height={h} rx={mix.length > 1 ? 0 : box.rx} fill={color(g, p.k)} fillOpacity={0.25 + 0.75 * f} />; })}
      </g>
    );
  };
  return (
    <div className="chart">
      <div className="plot" ref={ref}>
        {w > 0 && H > 0 && (
          <svg width={w} height={H} role="img" aria-label={spoken(`Recorded activity by weekday and hour, summed over the range${cells === "shade" ? "" : ", coloured by series"}`, busiest)}>
            {hatch.defs}
            {grid.map((row, r) => <g key={r}>{(ch + gap >= 12 || r % 2 === 0) && <text className="tick" x={0} y={r * (ch + gap) + ch / 2 + 4}>{DAYS[r]}</text>}{row.map((_, c) => cell(r, c))}</g>)}
            {[0, 6, 12, 18].map((hr) => <text key={hr} className="tick" x={labW + hr * (cw + gap)} y={H - 3}>{hourName(hr)}</text>)}
          </svg>
        )}
      </div>
      {cells !== "shade" && <Legend keys={keys} look={look} hidden={hidden} toggle={toggle} unpriced={whole} />}
      {tip.node}
    </div>
  );
}

// ------------------------------------------------------------------ project → model flow

export function FlowChart({ of, m, look }: { of: (limit: number) => Flow; m: ElementMeasure; look: Look }) {
  const [ref, { w, h: H0 }] = useBox();
  // As many projects and models as have room for a name each; the rest fold into Other.
  const limit = Math.max(2, Math.min(6, Math.floor(H0 / 18) - 1)), f = useMemo(() => of(limit), [of, limit]);
  const [hot, setHot] = useState<string | null>(null);
  const tip = useTip();
  const hatch = useUnpricedHatch();
  const { name, color, pick } = look;
  const H = Math.max(60, H0 - 4);
  // Unpriced responses hang under their node as a hatched stub of fixed height, never sized as money.
  const nodeW = 10, gap = H0 < 130 ? 4 : 8, most = Math.max(1, f.left.length, f.right.length), stub = f.total ? 8 : Math.min(20, (H - gap * (most - 1)) / most), labW = look.hide ? 0 : Math.min(200, w * 0.38);
  const x0 = labW, x1 = w - labW - nodeW;
  const usable = (items: FlowNode[]) => Math.max(0, H - gap * Math.max(0, items.length - 1) - stub * items.filter((it) => it.unpriced).length);
  const layout = (items: FlowNode[]) => {
    const u = usable(items);
    let y = 0;
    return new Map(items.map((it) => {
      const h = f.total && it.value ? Math.max(2, (it.value / f.total) * u) : 0, t = h + (it.unpriced ? stub : 0);
      const r = { y, h, t, value: it.value, unpriced: it.unpriced };
      y += t + gap;
      return [it.key, r];
    }));
  };
  const L = layout(f.left), R = layout(f.right), uL = usable(f.left), uR = usable(f.right);
  const off = new Map<string, number>();
  const at = (k: string, h: number) => { const y = off.get(k) ?? 0; off.set(k, y + h); return y; };
  const ribbon = (ya: number, hl: number, yb: number, hr: number) => {
    const xa = x0 + nodeW, xb = x1, mx = (xa + xb) / 2;
    return `M${xa} ${ya} C${mx} ${ya} ${mx} ${yb} ${xb} ${yb} L${xb} ${yb + hr} C${mx} ${yb + hr} ${mx} ${ya + hl} ${xa} ${ya + hl} Z`;
  };
  const links = f.links.flatMap((l) => {
    const a = L.get(l.from), b = R.get(l.to);
    if (!a || !b) return [];
    const out: { from: string; to: string; value: number; unpriced: number; d: string }[] = [];
    if (l.value && f.total) {
      const hl = (l.value / f.total) * uL, hr = (l.value / f.total) * uR;
      out.push({ ...l, unpriced: 0, d: ribbon(a.y + at(`L${l.from}`, hl), hl, b.y + at(`R${l.to}`, hr), hr) });
    }
    if (l.unpriced) {
      const hl = (stub * l.unpriced) / a.unpriced, hr = (stub * l.unpriced) / b.unpriced;
      out.push({ ...l, value: 0, d: ribbon(a.y + a.h + at(`l${l.from}`, hl), hl, b.y + b.h + at(`r${l.to}`, hr), hr) });
    }
    return out;
  });
  const share = (v: number) => (f.total ? ratio(v / f.total) : "");
  const suffix = (r: { value: number }) => (r.value ? share(r.value) : "Unpriced");
  const LINE = 15;
  const labelYs = (M: Map<string, { y: number; t: number }>) => { const ks = [...M.keys()]; const ys = spread(ks.map((k) => M.get(k)!.y + M.get(k)!.t / 2), LINE, H); return new Map(ks.flatMap((k, j) => (j && ys[j] - ys[j - 1] < LINE - 1 ? [] : [[k, ys[j] + 4] as const]))); };
  const LY = labelYs(L), RY = labelYs(R);
  const names = (g: "project" | "model", M: Map<string, { value: number }>) => { const ks = [...M.keys()], cut = clipAll(ks.map((k) => name(g, k)), labW - 14 - 7 * (Math.max(0, ...[...M.values()].map((r) => suffix(r).length)) + 1)); return new Map(ks.map((k, i) => [k, cut[i]])); };
  const LN = names("project", L), RN = names("model", R);
  const node = (x: number, r: { y: number; h: number; unpriced: number }, fill?: string) => <>
    {r.h > 0 && <rect className="node" x={x} y={r.y} width={nodeW} height={r.h} rx={3} style={fill ? { fill } : undefined} />}
    {r.unpriced > 0 && <rect x={x} y={r.y + r.h} width={nodeW} height={stub} rx={2} fill={hatch.fill} />}
  </>;
  return (
    <div className="chart">
      <div className="plot" ref={ref}>
        {w > 0 && H0 > 0 && (f.total > 0 || f.unpriced > 0) && (
          <svg width={w} height={H0} role="group" aria-label="Token flow from projects to models">
            {f.unpriced > 0 && hatch.defs}
            {links.map((l) => (
              <path key={`${l.from}\u0000${l.to}\u0000${l.unpriced ? "u" : "p"}`} className={`link ${hot && hot !== l.from && hot !== l.to ? "dim" : ""}`} d={l.d}
                fill={l.unpriced ? hatch.fill : color("model", l.to)} style={l.unpriced ? { fillOpacity: hot && hot !== l.from && hot !== l.to ? 0.15 : 0.75 } : undefined}
                onPointerMove={(e) => tip.show(e, <><div className="tt">{name("project", l.from)} → {name("model", l.to)}</div><div className="tr">{l.unpriced ? cellText(null, l.unpriced, fmtUSD) : <>{fmtMeasure(m, l.value)}<b>{share(l.value)}</b></>}</div></>)} onPointerLeave={tip.hide} />
            ))}
            {[...L].map(([k, r]) => (
              <g key={k} onPointerEnter={() => setHot(k)} onPointerLeave={() => setHot(null)}>
                {node(x0, r)}
                {!look.hide && LY.has(k) && <text className="nlabel" x={x0 - 10} y={LY.get(k)} textAnchor="end" {...press(name("project", k), real(k) ? () => pick("project", k) : undefined)}><title>{`${name("project", k)}${r.unpriced ? ` · ${cellText(r.value || null, r.unpriced, (v) => fmtMeasure(m, v))}` : ""}`}</title>{isolate(LN.get(k)!)} <tspan className="faint">{suffix(r)}</tspan></text>}
              </g>
            ))}
            {[...R].map(([k, r]) => (
              <g key={k} onPointerEnter={() => setHot(k)} onPointerLeave={() => setHot(null)}>
                {node(x1, r, color("model", k))}
                {!look.hide && RY.has(k) && <text className="nlabel" x={x1 + nodeW + 10} y={RY.get(k)} {...press(name("model", k), real(k) ? () => pick("model", k) : undefined)}><title>{`${name("model", k)}${r.unpriced ? ` · ${cellText(r.value || null, r.unpriced, (v) => fmtMeasure(m, v))}` : ""}`}</title>{isolate(RN.get(k)!)} <tspan className="faint">{suffix(r)}</tspan></text>}
              </g>
            ))}
          </svg>
        )}
      </div>
      {tip.node}
    </div>
  );
}

// ------------------------------------------------------------------ head to head

const MEASURE_WORDS: Record<ElementMeasure, string> = { total: "all tokens", output: "output tokens", cost: "estimated cost" };

export function DuelChart({ d, m, look, range, avg }: { d: Duel; m: ElementMeasure; look: Look; range: DashRange; avg: DuelAvg }) {
  const [ref, { w, h: H }] = useBox();
  const { hidden, toggle } = useHidden();
  const [hover, setHover] = useState<number | null>(null);
  const tip = useTip();
  const hatch = useUnpricedHatch();
  const { g, name, color, hide } = look;
  const view = useMemo(() => duelView(d, hidden, avg), [d, hidden, avg]);
  const n = d.P.buckets.length, cut = Math.max(0, d.cut - d.lead), whole = new Set(d.unpriced);
  const tall = H >= 130, padL = 40, padR = 46, padT = tall && d.marks.length ? 20 : 8, plotW = Math.max(10, w - padL - padR), plotH = Math.max(10, H - padT - 18);
  const X = (b: number) => padL + (n <= 1 ? plotW / 2 : (b / (n - 1)) * plotW), Y = (v: number) => padT + (1 - v) * plotH;
  const pt = (b: number, v: number): [number, number] => [X(b), Y(v)];
  const lines = d.keys.flatMap((k, i) => (hidden.has(k) ? [] : [{ k, i, c: color(g, k), sh: view.share[i], last: view.share[i].findLastIndex((v) => v != null) }]));
  // A line silent for more than one bucket has no current share to name.
  const ends = lines.filter((l) => l.last >= 0 && l.last >= n - 2).slice(0, Math.max(1, Math.floor(plotH / 13))).sort((a, b) => b.sh[b.last]! - a.sh[a.last]!);
  const endY = spread(ends.map((l) => Y(l.sh[l.last]!)), 13, padT + plotH + 7);
  const missing = d.since && `No ${hide ? "" : `${name("tool", d.since.tool)} `}history before ${fmtDayShort(d.since.t)}`;
  // A mark's name shows when it clears the one before it; its line and tooltip always do.
  let taken = 0;
  const marks = d.marks.map((k) => {
    const text = hide || !tall ? "" : clip(name("model", k.model), 150), x = Math.min(X(k.bucket) - 4, w - 12 - text.length * 6.4), clear = !!text && x >= taken;
    if (clear) taken = x + 20 + text.length * 6.4;
    return { ...k, text: clear ? text : "", x };
  });
  const said = (i: number, b: number) => {
    const s = view.share[i][b], v = view.value[i][b];
    if (s != null) return `${ratio(s)} · ${fmtMeasure(m, v!)}`;
    if (b + d.lead < d.from[i]) return "No history yet";
    return v == null || whole.has(d.keys[i]) ? "Unpriced" : b < cut && v > 0 ? fmtMeasure(m, v) : "Nothing recorded";
  };
  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect(), b = Math.max(0, Math.min(n - 1, Math.round((((e.clientX - box.left) * (w / (box.width || w)) - padL) / plotW) * (n - 1))));
    const day = bucketText(d.P, b, d.hourly ? range : "30d");
    setHover(b);
    tip.show(e, <>
      <div className="tt">{view.averaged && b >= cut ? `${fmtDayShort(view.start[b])} to ${day}` : day}{b === n - 1 ? " · so far" : ""}</div>
      {lines.map(({ k, i, c }) => <div key={k} className="tr"><i style={{ background: whole.has(k) ? UNPRICED_HATCH : c }} />{hide ? "" : name(g, k)}<b>{said(i, b)}</b></div>)}
      {b < cut ? <div className="tr">Not compared: {missing}</div> : hidden.size > 0 && <div className="tr">Share of the lines shown</div>}
    </>);
  };
  const markTip = (e: React.PointerEvent, k: DuelMark) => { e.stopPropagation(); tip.show(e, <><div className="tt">{hide ? "A model" : name("model", k.model)} first appears</div><div className="tr">{hide ? "" : name("tool", k.tool)}<b>{fmtDayShort(k.t)} {fmtClock(k.t)}</b></div></>); };
  return (
    <div className="chart">
      <div className="plot" ref={ref}>
        {w > 0 && H > 0 && n > 0 && (
          <svg width={w} height={H} onPointerMove={onMove} onPointerLeave={() => { setHover(null); tip.hide(); }} role="img"
            aria-label={`Each line's share of ${MEASURE_WORDS[m]} per ${d.hourly ? "hour" : "day"}${view.averaged ? ", averaged over 7 days" : ""}, with the days new models first appear. Latest: ${ends.map((l) => `${name(g, l.k)} ${ratio(l.sh[l.last]!)}`).join(", ")}${cut > 0 ? `. ${missing}: not compared there` : ""}.`}>
            {(plotH >= 90 ? [0, 0.25, 0.5, 0.75, 1] : [0, 0.5, 1]).map((f) => <g key={f}><line className={f === 0.5 ? "half" : f ? "grid" : "axis"} x1={padL} x2={w - padR} y1={Y(f)} y2={Y(f)} /><text className="tick" x={padL - 5} y={Y(f) + 4} textAnchor="end">{pct(f)}</text></g>)}
            {cut > 0 && <>{hatch.defs}<rect x={padL} y={padT} width={X(cut) - padL} height={plotH} fill={hatch.fill} opacity={0.3} />{missing!.length * 6.4 + 12 <= X(cut) - padL && <text className="tick halo" x={padL + 6} y={Y(0.62)}>{missing}</text>}</>}
            {marks.map((k) => (
              <g key={k.model} onPointerMove={(e) => markTip(e, k)}>
                <line className="mark" x1={X(k.bucket)} x2={X(k.bucket)} y1={k.text ? 14 : padT} y2={padT + plotH} /><rect x={X(k.bucket) - 6} y={0} width={12} height={padT + plotH} fill="transparent" />
                {k.text && <><rect x={k.x} y={3} width={8} height={8} rx={2} fill={color("model", k.model)} /><text className="tick" x={k.x + 12} y={11}>{k.text}</text></>}
              </g>
            ))}
            {lines.map(({ k, c, sh }) => <g key={k}><path className="stroke" d={gapLine(sh, pt)} stroke={c} />{sh.map((v, b) => (v != null && (b === hover || (sh[b - 1] == null && sh[b + 1] == null)) ? <circle key={b} cx={X(b)} cy={Y(v)} r={3} fill={c} /> : null))}</g>)}
            {hover != null && <line className="cross" x1={X(hover)} x2={X(hover)} y1={padT} y2={padT + plotH} />}
            {ends.map((l, j) => <g key={l.k}><circle className="ring" cx={X(l.last)} cy={Y(l.sh[l.last]!)} r={4} fill={l.c} /><text className="endval" x={w} y={endY[j] + 4} textAnchor="end">{ratio(l.sh[l.last]!)}</text><rect x={w - padR + 8} y={endY[j] - 6} width={3} height={12} rx={1.5} fill={l.c} /></g>)}
            {xTicks(d.P, d.hourly ? range : "30d", Math.max(2, Math.floor(plotW / 100))).map((t) => <text key={t.i} className="tick" x={X(t.i)} y={H - 4} textAnchor={edgeAnchor(X(t.i), w)}>{t.label}</text>)}
          </svg>
        )}
      </div>
      <Legend keys={d.keys} look={look} hidden={hidden} toggle={toggle} unpriced={whole} />
      {tip.node}
    </div>
  );
}

// ------------------------------------------------------------------ ranking

export function BarsChart({ parts: top, more, whole, fmt, look, sub }: { parts: Part[]; more?: () => Part[]; whole?: boolean; fmt: (v: number) => string; look: Look; sub?: (k: string) => string }) {
  const [ref, { w, h: H }] = useBox();
  const [all, setAll] = useState(false);
  const tip = useTip();
  const hatch = useUnpricedHatch();
  const { g, name, color, pick } = look;
  // Another range, measure or grouping ranks other keys: it opens on its top rows. New usage alone keeps the list open.
  const keys = top.map((p) => p.key).join("|");
  useLayoutEffect(() => setAll(false), [keys]);
  // The page passes a new `more` with new data; hovering redraws this chart alone and reuses the list.
  const everything = useMemo(() => (all && more ? more() : null), [all, more]);
  // Rows that do not fit fold into Other, so none is cut in half; a `whole` chart has few rows and keeps them all.
  const parts = everything ?? (H > 0 && !whole ? foldParts(top, Math.max(1, Math.floor(H / 14))) : top);
  const named = top.filter((p) => p.key !== OTHER).length;
  const max = Math.max(0, ...parts.map((p) => (p.key === OTHER ? 0 : p.value ?? 0))) || 1;
  const rows = parts.length + (everything ? 1 : 0), rowH = everything ? 26 : Math.min(44, H / Math.max(1, rows));
  const text = (p: Part) => cellText(p.value, p.unpriced, fmt);
  const label = (p: Part) => (p.key === OTHER && p.members ? `Other · ${fmtCount(p.members)} more` : name(g, p.key));
  const labW = look.hide ? 0 : Math.min(190, Math.max(...parts.map((p) => textPx(label(p)) + 12)), w * 0.45), cut = clipAll(parts.map(label), labW - 6);
  // The longest scale at which every bar still leaves room for its own value.
  const scale = Math.max(0, Math.min(...parts.flatMap((p) => (p.key === OTHER || !p.value ? [] : [(w - labW - 12 - 6.6 * text(p).length) / (p.value / max)]))));
  const open = (p: Part) => (p.key === OTHER && more ? () => { tip.hide(); setAll(true); } : real(p.key) && !whole ? () => pick(g, p.key) : undefined);
  return (
    <div className="chart">
      <div className="plot" ref={ref} style={everything ? { overflowY: "auto" } : undefined}>
        {w > 0 && H > 0 && (
          <svg width={w} height={Math.max(H, rows * rowH)} role="group" aria-label={everything ? `Ranking, all ${parts.length} largest first` : "Ranking, largest first"}>
            {hatch.defs}
            {parts.map((p, i) => {
              const y = i * rowH, bh = Math.min(18, rowH * 0.6), bw = p.value == null ? 2.5 * bh : Math.max(2, Math.min(w, scale) * (p.value / max));
              const folded = p.key === OTHER;
              return (
                <g key={p.key} onPointerMove={(e) => tip.show(e, <><div className="tt">{label(p)}</div><div className="tr">Value<b>{text(p)}</b></div>{folded && more && <div className="tr">Click to list every one</div>}{sub && <div className="tr">{sub(p.key)}</div>}</>)} onPointerLeave={tip.hide}>
                  {folded && more
                    ? <text className="rlabel rmore" x={0} y={y + rowH / 2 + 4} {...press(label(p), open(p))}>{look.hide ? `${label(p)}  ${text(p)}` : cut[i]}</text>
                    : !look.hide && <text className="rlabel" x={0} y={y + rowH / 2 + 4} {...press(label(p), open(p))}>{cut[i]}</text>}
                  {folded
                    ? !look.hide && <text className="tick num" x={labW} y={y + rowH / 2 + 4}>{text(p)}</text>
                    : <>
                      <rect x={labW} y={y + (rowH - bh) / 2} width={bw} height={bh} rx={Math.min(4, bw / 2)} fill={p.value == null ? hatch.fill : color(g, p.key)} />
                      <text className="tick num" x={labW + bw + 8} y={y + rowH / 2 + 4}>{text(p)}</text>
                    </>}
                </g>
              );
            })}
            {everything && <text className="rlabel rmore" x={0} y={parts.length * rowH + rowH / 2 + 4} {...press(`Show the top ${named} only`, () => { tip.hide(); setAll(false); })}>Show the top {named} only</text>}
          </svg>
        )}
      </div>
      {tip.node}
    </div>
  );
}

// ------------------------------------------------------------------ totals, big number, burn

/** A tile's dollars: from $1,000 the cents only make the figure harder to read. */
const tileUSD = (v: number) => (v >= 1000 ? `$${Math.round(v).toLocaleString("en-US")}` : fmtUSD(v));
const ESTIMATE = "API-equivalent estimate, not your bill";
const leftOut = (n: number) => `${fmtCount(n)} unpriced ${n === 1 ? "response" : "responses"} not included`;

export function Kpis({ cur, prev, comparable, why }: { cur: Totals; prev: Totals; comparable: boolean; why: string }) {
  const delta = (k: "tokens" | "cost" | "responses" | "output") => <Delta a={cur[k]} b={prev[k]} comparable={comparable} why={why} />;
  const items = [
    { k: "Tokens", v: fmtTokens(cur.tokens), d: delta("tokens") },
    { k: "Est. cost", v: unpricedOnly(cur) ? "Unpriced" : tileUSD(cur.cost), d: costComparable(cur, prev) ? delta("cost") : null, note: cur.unpriced ? `${fmtCount(cur.unpriced)} unpriced` : "Not your bill", title: cur.unpriced ? leftOut(cur.unpriced) : ESTIMATE },
    { k: "Responses", v: fmtCount(cur.responses), d: delta("responses") },
    { k: "Output", v: fmtTokens(cur.output), d: delta("output") },
  ];
  return (
    <div className="kpis" style={{ "--chars": Math.max(...items.map((it) => it.v.length)) } as React.CSSProperties}>
      {items.map((it) => (
        <div key={it.k} className="kpi">
          <div className="eyebrow">{it.k}</div>
          <div className="kval num"><span>{it.v}</span></div>
          <div className="kfoot">{it.d}{it.note && <span className="faint" title={it.title}>{it.note}</span>}</div>
        </div>
      ))}
    </div>
  );
}

export function Delta({ a, b, comparable, why }: { a: number; b: number; comparable: boolean; why: string }) {
  if (!comparable) return <span className="kdelta" title="The previous period of the same length isn't fully recorded on this computer.">No comparison · {why}</span>;
  if (!b) return <span className="kdelta">{a ? "New" : "No change"}</span>;
  const p = ((a - b) / b) * 100;
  return <span className="kdelta" title="Change from the previous period of the same length. Neither good nor bad.">{p > 0 ? "↑" : p < 0 ? "↓" : ""} {Math.abs(p) >= 10 ? Math.round(Math.abs(p)) : Math.abs(p).toFixed(1)}%<span className="vs"> vs previous</span></span>;
}

function Spark({ vals, color }: { vals: (number | null)[]; color: string }) {
  const [ref, { w, h }] = useBox();
  const hatch = useUnpricedHatch();
  // Bars, not a line: the last stretch has only begun, and a line would fall to it as if use had stopped.
  return <div className="spark" ref={ref}>{w > 0 && h > 0 && <svg width={w} height={h} aria-hidden="true">{vals.includes(null) && hatch.defs}{sparkBars(vals, w, h).map((b) => <rect key={b.x} x={b.x} y={h - b.h} width={b.w} height={b.h} rx={1.5} fill={b.unpriced ? hatch.fill : color} />)}</svg>}</div>;
}

export function NumberTile({ value, label, note, delta, spark }: { value: string; label: string; note?: string; delta: ReactNode; spark: (number | null)[] }) {
  return (
    <div className="ntile">
      <div className="nval num">{value}</div>
      <div className="nfoot"><span className="faint">{label}</span>{delta}{note && <span className="faint" style={{ flex: "1 1 0", minWidth: 0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} title={note}>{note}</span>}</div>
      <Spark vals={spark} color="var(--accent)" />
    </div>
  );
}

export function BurnTile({ b }: { b: Burn }) {
  const [ref, { w, h }] = useBox();
  const hatch = useUnpricedHatch();
  const max = Math.max((b.projected ?? b.spent) / Math.max(1, b.daysInMonth) * 1.6, ...b.daily, 1e-9);
  const bw = w / b.daysInMonth, note = `${b.unpriced ? `${leftOut(b.unpriced)}. ` : ""}${ESTIMATE}.`;
  return (
    <div className="ntile" title={note}>
      <div className="burnrow">
        <div><div className="nval num">{b.spent || !b.unpriced ? tileUSD(b.spent) : "Unpriced"}</div><div className="faint">so far this month</div></div>
        {b.perDay == null ? b.spent > 0 && <div className="r faint">No priced days in the last 7 days</div>
          : (b.spent > 0 || !b.unpriced) && <div className="r"><div className="nval small num">{tileUSD(b.projected ?? 0)}</div><div className="faint">by month end, at {fmtUSD(b.perDay)} a day</div></div>}
      </div>
      <div className="spark" ref={ref}>
        {w > 0 && h > 0 && <svg width={w} height={h} role="img" aria-label="Estimated cost per day this month, with the rest projected at the recent pace">
          {b.unpriced > 0 && hatch.defs}
          {b.daily.map((v, i) => {
            const future = i >= b.dayOfMonth, val = future ? b.perDay ?? 0 : v, bh = Math.max(1, (val / max) * (h - 2));
            if (future && b.perDay == null) return null;
            if (!future && !v && b.dailyUnpriced[i]) return <rect key={i} x={i * bw + 1} y={h - Math.min(6, h)} width={Math.max(1, bw - 2)} height={Math.min(6, h)} rx={1.5} fill={hatch.fill}><title>{`Day ${i + 1}: ${cellText(null, b.dailyUnpriced[i], fmtUSD)}`}</title></rect>;
            return <rect key={i} x={i * bw + 1} y={h - bh} width={Math.max(1, bw - 2)} height={bh} rx={2} className={future ? "cbar proj" : "cbar"} fill="var(--accent)" />;
          })}
        </svg>}
      </div>
      <div className="faint tiny">{note}</div>
    </div>
  );
}

export function UnpricedNote({ models, name, hide }: { models: { model: string; responses: number }[]; name: Namer; hide: boolean }) {
  const text = noteText(models, name, hide);
  return <p className="faint tiny" style={{ margin: "6px 0 0", flex: "none", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} title={text}>{text}</p>;
}

const TOKEN_TYPE = { input: "Uncached input", cacheRead: "Cache read", cacheWrite: "Cache write", output: "Output" } as const;

/** Estimated cost per token type, largest first, under the blended price per million priced tokens. */
export function CostMixChart({ m, look }: { m: CostMix; look: Look }) {
  if (!m.tokens) return <div className="cempty">{m.unpriced ? `Only unpriced responses: ${fmtCount(m.unpriced)}.` : "No priced usage in this range."}</div>;
  const share = (v: number) => (m.cost ? ratio(v / m.cost) : "0%");
  const perM = (cost: number, tokens: number) => (tokens ? `${fmtUSD((cost / tokens) * 1e6)} per million` : "no tokens");
  const bars: Part[] = m.parts.filter((p) => p.cost > 0 || p.tokens > 0).map((p) => ({ key: p.type, value: p.cost, unpriced: 0 }));
  const of = (k: string) => m.parts.find((p) => p.type === k)!;
  return (
    <div className="costmix">
      <div className="cmhead" title={m.unpriced ? `${fmtCount(m.unpriced)} unpriced responses not included` : undefined}><b className="num">{perM(m.cost, m.tokens)}</b><span className="faint"> tokens · {fmtTokens(m.tokens)} priced{m.unpriced ? ` · ${fmtCount(m.unpriced)} unpriced` : ""}</span></div>
      <BarsChart whole parts={bars} fmt={(v) => `${fmtUSD(v)} · ${share(v)}`} look={{ ...look, name: (_g, k) => TOKEN_TYPE[k as keyof typeof TOKEN_TYPE] ?? k, color: () => "var(--accent)", pick: () => {} }}
        sub={(k) => `${fmtTokens(of(k).tokens)} tokens · ${perM(of(k).cost, of(k).tokens)}`} />
    </div>
  );
}

// ------------------------------------------------------------------ exact table

export function TableChart({ rows, g, look }: { rows: TableRow[]; g: GroupDim; look: Look }) {
  const { name, color, pick } = look;
  const [ref, { h }] = useBox();
  // The board never scrolls, so neither does the table: it shows the rows that fit and counts them in its heading.
  const px = h > 0 && h < 130 ? 21 : 34, fits = h > 0 ? Math.max(1, Math.floor(h / px) - 1) : 40, more = rows.length - fits;
  const none = (title: string, text: string) => <span className="faint" title={title}>{text}</span>;
  return (
    <div className="tablewrap" ref={ref}>
      <table className="xtable" style={{ "--row": `${px}px` } as React.CSSProperties}>
        <thead><tr>
          <th title={more > 0 ? `${more} smaller ${more === 1 ? "row" : "rows"} not shown. Make the widget taller to see more.` : undefined}>{g === "model" ? "Model" : g === "project" ? "Project" : "Provider"}{more > 0 && ` · top ${fits} of ${rows.length}`}</th>
          <th className="r">Tokens</th><th className="r c-out">Output</th>
          <th className="r c-cache" title="Tokens read from cache, and their share of all input">From cache</th>
          <th className="r c-size" title="The median response in tokens, and the size 95 of 100 stay under">Typical size, large</th>
          <th className="r">Est. cost</th><th className="r c-resp">Responses</th><th className="c-share">Share</th>
        </tr></thead>
        <tbody>
          {rows.slice(0, fits).map((r) => (
            <tr key={r.key}>
              <td className="c-name"><button className="lname" title={name(g, r.key)} onClick={() => r.key !== UNATTRIBUTED && pick(g, r.key)}>{g === "project" ? <ProjectIcon path={r.key} name={name(g, r.key)} color={color(g, r.key)} /> : <i className="dot" style={{ background: color(g, r.key) }} />}<span>{look.hide ? "" : name(g, r.key)}</span></button></td>
              <td className="r num">{fmtTokens(r.tokens)}</td><td className="r num c-out">{fmtTokens(r.output)}</td>
              <td className="r num c-cache">{r.cacheRead == null ? none("These responses do not report cache reads", "Not reported") : <>{fmtTokens(r.cacheRead)}{r.cacheShare != null && <span className="faint" title={r.cacheUnreported ? `${responses(r.cacheUnreported)} not counted: they do not report cache reads` : undefined}> {ratio(r.cacheShare)}{r.cacheUnreported > 0 && "*"}</span>}</>}</td>
              <td className="r num c-size">{r.typical == null ? none("This tool records whole turns or sessions, not single responses", "Not recorded") : <>{fmtTokens(r.typical)}<span className="faint">, {fmtTokens(r.large)}</span></>}</td>
              <td className="r num">{r.cost == null ? none("These responses use a model with no public price", "Unpriced") : <>{fmtUSD(r.cost)}{r.unpriced > 0 && <span className="faint" title={leftOut(r.unpriced)}> + {fmtCount(r.unpriced)} unpriced</span>}</>}</td>
              <td className="r num c-resp">{fmtCount(r.responses)}</td>
              <td className="c-share"><span className="share"><i style={{ width: `${Math.max(1, r.share * 100)}%`, background: color(g, r.key) }} /></span><span className="faint num"> {tenths(r.share)}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
