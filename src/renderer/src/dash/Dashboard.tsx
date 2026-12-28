// One named dashboard: a grid of widgets on 12 columns, each with its own range and size, beside an optional
// selection panel (tools, models, projects). Widgets follow the selection unless pinned. Drag a widget by its
// title to move it, drag its corner to resize it (react-grid-layout); the widget menu does the same from the keyboard.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import GridLayout from "react-grid-layout";
import { createScaledStrategy, gridBounds, minMaxSize, verticalCompactor, type Compactor, type Layout, type LayoutConstraint, type LayoutItem } from "react-grid-layout/core";
import "react-grid-layout/css/styles.css";
import {
  aboutOf, AVG_LABEL, CELLS_LABEL, duelHourly, ELEMENT_ORDER, ELEMENTS, GROUP_LABEL, HEIGHTS, MAX_CHARTS, MEASURE_LABEL, newElement, placeInOrder, RANGE_IDS, SECTIONS, WIDTHS,
  type Dashboard, type DashElement, type DuelAvg, type ElementKind, type ElementMeasure, type HeatCells, type ElWidth, type GroupDim, type Scope,
} from "@shared/dashboards";
import { burn, costMix, duel, facets, flow, heat, inScope, parts, projectColors, readWritten, scopeOf, selectShared, series, spark, table, totals, unpricedModels, type Price } from "@shared/dashdata";
import { fmtCount, fmtDate, fmtDayShort, fmtTokens, OTHER, period, RANGES, UNATTRIBUTED } from "@shared/query";
import { limitLines } from "@shared/limit-rows";
import { LIMIT_TOOLS, sourceTool, TOOL_NAMES, type AppSnapshot, type DashRange, type LimitSourceId, type LimitToolId, type ToolId, type UsageRecord } from "@shared/types";
import { ProjectIcon } from "../icons";
import { Dialog, Icon } from "../ui";
import { Heartbeat, ToolLimits } from "../views/Limits";
import { BarsChart, BurnTile, CostMixChart, Delta, DuelChart, FlowChart, fmtMeasure, HeatmapChart, Kpis, leftOut, NumberTile, TableChart, TimeChart, UnpricedNote, type Colorer, type Look, type Namer, type Pick } from "./charts";
import { COLS, dropped, previewStep, type Resizing, firstFree, fitPx, GAP, moveBy, reading, resizeShared, rowsFromPx, settle, snapWidth } from "./layout";
import { costComparable, unpricedOnly } from "./unpriced";

const SCOPE_KEY: Record<GroupDim, keyof Scope> = { model: "models", project: "projects", tool: "tools" };
// Corner drag snaps to the five widths and the three heights (the grid draws in pixels, `row` per row); a widget that
// fits its content keeps its height. gridBounds keeps it inside 12 columns.
const snapTo = (fitted: Set<string>, row: number): LayoutConstraint => ({
  name: "snapWidths",
  constrainSize: (item, w, h) => ({ w: snapWidth(w, item.x), h: fitted.has(item.i) ? item.h : row * Math.min(3, Math.max(1, Math.round(h / row))) }),
});

export interface DashProps {
  d: Dashboard;
  set: (d: Dashboard) => void;
  snap: AppSnapshot;
  records: UsageRecord[];
  now: number;
  price: Price;
  name: Namer;
  color: Colorer;
  focus: boolean;
  onRename: () => void;
  onDuplicate: () => void;
  onDelete: (() => void) | null;
}

const scopeCount = (s: Scope) => s.tools.length + s.models.length + s.projects.length;

export function DashboardView(props: DashProps) {
  const { d, set } = props;
  // Projects take their colours from the whole history, so no two in use together share one; a colour set by hand wins.
  const [colorsOf] = useState(projectColors), given = colorsOf(props.records), named = props.color, own = props.snap.settings.colors;
  const color = useCallback<Colorer>((g, k) => (g === "project" && !own[`project:${k}`] && given.get(k)) || named(g, k), [given, named, own]);
  const p = { ...props, color };
  const [library, setLibrary] = useState(false);
  const [panel, setPanel] = useState(false);
  const [undo, setUndo] = useState<{ e: DashElement; i: number } | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });

  // The board's box: what is left of the window under the header and notes. The board always fits it.
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const read = () => setBox((b) => (b.w === el.clientWidth && b.h === el.clientHeight ? b : { w: el.clientWidth, h: el.clientHeight }));
    const ro = new ResizeObserver(read);
    ro.observe(el);
    read();
    return () => ro.disconnect();
  }, []);
  useEffect(() => { if (!undo) return; const t = setTimeout(() => setUndo(null), 7000); return () => clearTimeout(t); }, [undo]);
  const toggle = (g: GroupDim, key: string) => {
    const k = SCOPE_KEY[g];
    const cur = d.scope[k] as string[];
    set({ ...d, scope: { ...d.scope, [k]: cur.includes(key) ? cur.filter((x) => x !== key) : [...cur, key] } });
  };
  const latest = useRef({ d, set });
  latest.current = { d, set };
  /** Narrows the board to what a chart was clicked on; the same function for good, so no chart redraws for it. */
  const pick = useCallback<Pick>((g, key) => {
    const { d, set } = latest.current, k = SCOPE_KEY[g], cur = d.scope[k] as string[];
    if (key !== OTHER && !cur.includes(key)) set({ ...d, scope: { ...d.scope, [k]: [...cur, key] } });
  }, []);
  const setEls = (elements: DashElement[]) => set({ ...d, elements });
  // A size change goes to the neighbour sharing the moved edge first (resizeShared); settle() keeps the places free of overlaps.
  const setEl = (id: string, patch: Partial<DashElement>) => {
    const e = d.elements.find((x) => x.id === id);
    if (e && (patch.w !== undefined || patch.h !== undefined)) {
      const { w = e.w, h = e.h, ...rest } = patch;
      setEls(resizeShared(d.elements.map((x) => (x.id === id ? { ...x, ...rest } : x)), id, w, h));
    } else setEls(settle(d.elements.map((x) => (x.id === id ? { ...x, ...patch, wide: (patch.w ?? x.w) === 12 } : x))));
  };
  // Saved places change only when the person drops or resizes, never from a display-only change (window size, wide-window
  // columns, widening for readability), so merely looking at the board on another screen does not rewrite it.
  const takePlaces = (l: Layout) => {
    const moved = rowsFromPx(d.elements, l, f.row);
    // A board drawn re-flowed (widths changed for display) shows its reading order, not its saved places: there a drop
    // changes the order, and the saved places follow that order.
    const reflowed = f.items.some((it) => it.w !== d.elements.find((e) => e.id === it.i)?.w);
    setEls(reflowed ? placeInOrder(reading(moved)) : settle(moved));
  };
  const remove = (id: string) => {
    const i = d.elements.findIndex((e) => e.id === id);
    if (i < 0) return;
    setUndo({ e: d.elements[i], i });
    set({ ...d, elements: d.elements.filter((x) => x.id !== id) });
  };
  const add = (e: DashElement) => { setEls([...d.elements, { ...e, ...firstFree(d.elements, e.w, e.h) }]); setLibrary(false); };

  // Limits widgets are as tall as their lines; each reports its content height once drawn.
  const [need, setNeed] = useState<Record<string, number>>({});
  const needs = useMemo(() => Object.fromEntries(d.elements.filter((e) => e.kind === "limits" && need[e.id]).map((e) => [e.id, need[e.id]])), [d.elements, need]);
  const onNeed = useCallback((id: string, px: number) => setNeed((n) => (Math.abs((n[id] ?? 0) - px) < 2 ? n : { ...n, [id]: px })), []);
  const f = useMemo(() => fitPx(d.elements, box.w, box.h, needs), [d.elements, box.w, box.h, needs]);
  // While a corner drag runs, the grid draws each step through this compactor: the board the drop would save, drawn
  // the way the page draws it, so the preview and the result are the same board even when the window re-flows it.
  // The drag's start width and the pointer's latest size: the grid hands the drop the drawn item, whose height the page
  // may stretch to the last row, so the drop uses the size the pointer asked for.
  const resizing = useRef<Resizing | null>(null);
  const live = useRef({ els: d.elements, w: box.w, h: box.h, needs });
  live.current = { els: d.elements, w: box.w, h: box.h, needs };
  // A moved widget pushes what it overlaps one grid row at a time, which is one pixel here: held in place while it is
  // dragged, it pushes them below itself at once.
  const dragging = useRef<string | null>(null);
  const compactor = useMemo<Compactor>(() => ({
    ...verticalCompactor,
    compact(l, cols) {
      const r = resizing.current, moving = r ? l.find((it) => it.i === r.id) : undefined;
      if (dragging.current) {
        const held = verticalCompactor.compact(l.map((it) => (it.i === dragging.current ? { ...it, static: true } : it)), cols);
        // Compacted once more, free: the dragged widget settles into its slot, so the placeholder shows the drop.
        return verticalCompactor.compact(held.map((it) => (it.i === dragging.current ? { ...it, static: false } : it)), cols);
      }
      if (!r || !moving) return verticalCompactor.compact(l, cols);
      const at = new Map(previewStep(r, moving, live.current.els, live.current.w, live.current.h, live.current.needs).map((it) => [it.i, it]));
      return l.map((it) => { const s = at.get(it.i); return s ? { ...it, x: s.x, y: s.y, w: s.w, h: s.h } : it; });
    },
  }), []);
  const strategy = useMemo(() => createScaledStrategy(f.scale), [f.scale]);
  const layout = useMemo<LayoutItem[]>(() => f.items.map((it) => ({ ...it, minW: 3, ...(needs[it.i] ? { minH: it.h, maxH: it.h } : { minH: f.row, maxH: 3 * f.row }) })), [f.items, f.row, needs]);
  const constraints = useMemo(() => [gridBounds, minMaxSize, snapTo(new Set(Object.keys(needs)), f.row)], [needs, f.row]);
  const order = reading(d.elements).map((e) => e.id);

  return (
    <div className={`dash ${p.focus ? "focus" : ""}`}>
      {!p.focus && (
        <header className="dhead">
          <div className="dtitle">
            <h1><button className="rename" onClick={p.onRename} title="Rename this dashboard">{d.name}</button></h1>
          </div>
          <div className="grow" />
          <button className="btn" aria-pressed={panel} onClick={() => setPanel(!panel)}>{panel ? "Hide selection" : `Selection${scopeCount(d.scope) ? ` (${scopeCount(d.scope)})` : ""}`}</button>
          <button className="btn primary" disabled={d.elements.length >= MAX_CHARTS} title={d.elements.length >= MAX_CHARTS ? `A dashboard holds up to ${MAX_CHARTS} charts` : undefined} onClick={() => setLibrary(true)}>{Icon.plus} Add chart</button>
          <details className="menu">
            <summary className="btn ghost" aria-label="Dashboard actions">{Icon.more}</summary>
            <div className="menubox">
              <button onClick={p.onRename}>Rename…</button>
              <button onClick={p.onDuplicate}>Duplicate</button>
              {p.onDelete && <button className="danger" onClick={p.onDelete}>Delete…</button>}
            </div>
          </details>
        </header>
      )}

      <div className={`dbody ${panel && !p.focus ? "" : "nopanel"}`}>
        {panel && !p.focus && <SelectionPanel onClose={() => setPanel(false)} d={d} records={p.records} now={p.now} toggle={toggle} clear={(k) => set({ ...d, scope: { ...d.scope, [k]: [] } })} clearAll={() => set({ ...d, scope: { tools: [], models: [], projects: [] } })} name={p.name} color={p.color} />}
        <div className="gridwrap">
          {!p.snap.history.complete && <div className="note"><b>Reading history…</b> charts fill in as files are read.</div>}
          {d.elements.length === 0 && (
            <div className="emptydash">
              <h2>Choose what this dashboard should answer.</h2>
              <button className="btn primary" onClick={() => setLibrary(true)}>{Icon.plus} Add chart</button>
            </div>
          )}
          <div ref={boxRef} className="wbox">
            {box.w > 0 && d.elements.length > 0 && (
              <div className="stage" style={{ width: f.W, transform: `scale(${f.scale})`, left: (box.w - f.W * f.scale) / 2 }}>
                <GridLayout width={f.W} layout={layout} autoSize positionStrategy={strategy} constraints={constraints}
                  gridConfig={{ cols: COLS, rowHeight: 1, margin: [GAP, 0], containerPadding: [0, 0] }}
                  dragConfig={{ enabled: !p.focus, handle: ".elhead", cancel: "button, summary, details, select, input" }}
                  resizeConfig={{ enabled: !p.focus, handles: ["se"] }}
                  onDragStart={(_l, o) => { dragging.current = o?.i ?? null; }}
                  onDragStop={(l) => { dragging.current = null; takePlaces(l); }}
                  compactor={compactor}
                  onResizeStart={(_l, o) => { const h = Math.max(1, Math.round((o?.h ?? 0) / f.row)); resizing.current = o ? { id: o.i, w: o.w, h, now: { w: o.w, h } } : null; }}
                  onResizeStop={(l) => { const r = resizing.current; resizing.current = null; if (r) setEls(dropped(d.elements, r, r.now)); else takePlaces(l); }}>
                  {d.elements.map((e) => (
                    <div key={e.id}>
                      <Widget e={e} p={p} pick={pick} onNeed={onNeed}
                        onChange={(patch) => setEl(e.id, patch)}
                        onMove={(by) => setEls(moveBy(d.elements, e.id, by))}
                        onRemove={() => remove(e.id)}
                        first={order[0] === e.id} last={order[order.length - 1] === e.id} />
                    </div>
                  ))}
                </GridLayout>
              </div>
            )}
          </div>
        </div>
      </div>

      {undo && (
        <div className="toast" role="status">
          Removed {undo.e.title ?? ELEMENTS[undo.e.kind].title}.
          <button className="toastbtn" onClick={() => { const els = d.elements.slice(); els.splice(undo.i, 0, undo.e); setEls(settle(els)); setUndo(null); }}>Undo</button>
        </div>
      )}
      {library && <ChartBank d={d} add={add} onClose={() => setLibrary(false)} />}
    </div>
  );
}

export function SelectionPanel({ d, records, now, toggle, clear, clearAll, name, color, onClose }: {
  onClose: () => void; d: Dashboard; records: UsageRecord[]; now: number; toggle: (g: GroupDim, k: string) => void; clear: (k: keyof Scope) => void; clearAll: () => void; name: Namer; color: Colorer;
}) {
  const [q, setQ] = useState("");
  const fac = useMemo(() => facets(records, d.range, now, d.scope), [records, d.range, now, d.scope]);
  const section = (g: GroupDim, items: { key: string; value: number }[], title: string, searchable = false) => {
    const sel = d.scope[SCOPE_KEY[g]] as string[];
    const shown = searchable && q ? items.filter((it) => name(g, it.key).toLowerCase().includes(q.toLowerCase())) : items;
    const rows = searchable ? shown.filter((it, i) => i < 60 || sel.includes(it.key)) : shown, max = items[0]?.value || 1;
    return (
      <section className="facet">
        <div className="fhead"><span className="eyebrow">{title}</span>{sel.length > 0 && <button className="link" onClick={() => clear(SCOPE_KEY[g])}>Clear {sel.length}</button>}</div>
        {searchable && items.length > 8 && <input className="s fsearch" placeholder="Find a project" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a project" />}
        <div className="fitems">
          {rows.map((it) => {
            const on = sel.includes(it.key);
            return (
              <label key={it.key} className={`fitem ${on ? "on" : ""}`} title={g === "project" && it.key !== UNATTRIBUTED ? it.key : undefined}>
                <input type="checkbox" checked={on} onChange={() => toggle(g, it.key)} />
                {g === "project" ? <ProjectIcon path={it.key} name={name(g, it.key)} color={color(g, it.key)} /> : <i className="dot" style={{ background: color(g, it.key) }} />}
                <span className="fname">{name(g, it.key)}</span>
                <span className="fval num">{fmtTokens(it.value)}</span>
                <span className="fbar" style={{ width: `${(it.value / max) * 100}%` }} />
              </label>
            );
          })}
          {rows.length < shown.length && <div className="faint">{fmtCount(shown.length - rows.length)} more: type a name above to find one.</div>}
          {!items.length && <div className="faint">Nothing in this range.</div>}
        </div>
      </section>
    );
  };
  return (
    <aside className="selpanel" aria-label="Selection">
      <div className="fhead top"><span className="eyebrow">Selection · {RANGES[d.range].label}</span>{scopeCount(d.scope) > 0 ? <button className="link" onClick={clearAll}>Show everything</button> : <span className="faint">Everything</span>}<button className="ib" aria-label="Close selection" onClick={onClose}>{Icon.close}</button></div>
      {section("tool", fac.tools, "Providers")}
      {section("model", fac.models, "Models")}
      {section("project", fac.projects, "Projects", true)}
    </aside>
  );
}

// ------------------------------------------------------------------ one widget

interface WidgetProps {
  e: DashElement; p: DashProps; pick: Pick; first: boolean; last: boolean;
  onChange: (patch: Partial<DashElement>) => void; onMove: (by: -1 | 1) => void; onRemove: () => void;
  /** Called with a Limits widget's content height, so the board can draw it no taller. */
  onNeed?: (id: string, px: number) => void;
}
/** A limit's line at its full height; in a widget too short for every line, the lines shrink together (styles.css). */
const LIMIT_LINE = 36;

export function Widget({ e, p, pick, first, last, onChange, onMove, onRemove, onNeed }: WidgetProps) {
  const art = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = art.current, list = el?.querySelector<HTMLElement>(".wlimits");
    if (!el || !list || !onNeed) return;
    const read = () => onNeed(e.id, el.offsetHeight - list.clientHeight + list.querySelectorAll(".lrow").length * LIMIT_LINE);
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  });
  const spec = ELEMENTS[e.kind];
  // Limits shows the tool chosen in its own menu, so a pin says nothing about it.
  const pinned = e.kind !== "limits" && !!e.pinned, scope = scopeOf(p.d, e);
  const range = spec.ranged ? e.range : "month", sel = LIVE.has(e.kind) ? null : selectShared(p.records, scope, range, p.now), cur = sel?.cur;
  const unpriced = useMemo(() => (cur && e.measure === "cost" && e.kind !== "number" ? unpricedModels(cur, p.price) : []), [e.measure, e.kind, cur, p.price]);
  const title = e.title ?? (e.kind === "number" ? MEASURE_LABEL[e.measure] : spec.title);
  const { folders } = p.snap.settings, noHistory = e.kind !== "limits" && !folders?.some((f) => f.enabled);
  // Every cost is priced with one current list, so a widget that shows cost names that list's date first, where a clamped line still shows it.
  const costShown = e.kind === "kpis" || e.kind === "burn" || e.kind === "costmix" || e.kind === "table" || (spec.measures.includes("cost") && e.measure === "cost");
  const priceDate = !costShown ? "" : /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])/.test(p.snap.prices.fetchedAt) ? `${fmtDate(p.snap.prices.fetchedAt)} prices. ` : "Undated prices. ";
  const pinnedText = scopeCount(scope) ? [...scope.tools.map((t) => TOOL_NAMES[t]), ...scope.models.map((m) => p.name("model", m)), ...scope.projects.map((x) => p.name("project", x))].join(", ") : "Everything";

  return (
    <article ref={art} className={`el h${e.h} ${pinned ? "pinned" : ""}`} aria-label={title}>
      <header className="elhead">
        <span className="handle" aria-hidden="true">{Icon.drag}</span>
        <div className="eltitle" title={`${spec.question}${pinned ? ` · Pinned to ${pinnedText}` : ""}`}>
          <h3>{title}{pinned && <span className="pin"> · {pinnedText}</span>}</h3>
        </div>
        {spec.ranged && (
          <select className="s chip" value={e.range} aria-label={`Range of ${title}`} onChange={(ev) => onChange({ range: ev.target.value as DashRange })}>
            {RANGE_IDS.map((r) => <option key={r} value={r}>{RANGES[r].short}</option>)}
          </select>
        )}
        <WidgetMenu e={e} range={range} first={first} last={last} onChange={onChange} onMove={onMove} onRemove={onRemove}
          limitTools={e.kind === "limits" ? LIMIT_TOOLS.filter((t) => t === e.tool || limitLines(p.snap, t, []).length > 0) : []}
          pin={() => onChange({ pinned: e.pinned ? null : { tools: [...p.d.scope.tools], models: [...p.d.scope.models], projects: [...p.d.scope.projects] } })} />
        <button className="ib x" title="Remove" aria-label={`Remove ${title}`} onClick={onRemove}>{Icon.close}</button>
      </header>
      {(!p.focus || priceDate) && <p className="elabout">{priceDate}{!p.focus && aboutOf(e, range)}</p>}
      <div className="elbody">{noHistory ? <div className="cempty">{folders?.length ? "Every history folder is unticked. Tick one in Settings, Data." : "No usage yet. Use a coding tool and it shows here by itself. Is its history elsewhere? Add that folder in Settings, Data."}</div> : e.kind === "limits" ? <LimitsBody p={p} tool={e.tool} />
        : e.kind === "heartbeat" ? <HeartbeatBody p={p} scope={scope} hideNames={e.hideNames} />
        : <Chart e={e} p={p} pick={pick} scope={scope} range={range} sel={sel!} />}</div>
      {!noHistory && unpriced.length > 0 && <UnpricedNote models={unpriced} name={p.name} hide={e.hideNames} />}
    </article>
  );
}

const WIDTH_LABEL: Record<ElWidth, string> = { 3: "¼", 4: "⅓", 6: "½", 8: "⅔", 12: "Full" };

function WidgetMenu({ e, range, first, last, onChange, onMove, onRemove, pin, limitTools }: { e: DashElement; range: DashRange; first: boolean; last: boolean; onChange: (p: Partial<DashElement>) => void; onMove: (by: -1 | 1) => void; onRemove: () => void; pin: () => void; limitTools: LimitToolId[] }) {
  const { groups, measures } = ELEMENTS[e.kind];
  const ref = useRef<HTMLDetailsElement>(null);
  // A key press counts no clicks. It closes the menu it stands in, so the focus goes to the menu's own button, not off the page.
  const close = (ev: React.MouseEvent) => { const menu = ref.current; if (!menu) return; menu.open = false; if (!ev.detail) menu.querySelector("summary")?.focus(); };
  return (
    <details className="menu wmenu" ref={ref}>
      <summary className="ib" aria-label="Widget options" title="Options">{Icon.more}</summary>
      <div className="menubox wide">
        {groups.length > 1 && <label className="mrow">Split by<select className="s" value={e.group} onChange={(ev) => onChange({ group: ev.target.value as GroupDim })}>{groups.map((g) => <option key={g} value={g}>{GROUP_LABEL[g]}</option>)}</select></label>}
        {measures.length > 1 && <label className="mrow">Measure<select className="s" value={e.measure} onChange={(ev) => onChange({ measure: ev.target.value as ElementMeasure })}>{measures.map((m) => <option key={m} value={m}>{MEASURE_LABEL[m]}</option>)}</select></label>}
        {e.kind === "heatmap" && <label className="mrow">Cells<select className="s" value={e.cells} onChange={(ev) => onChange({ cells: ev.target.value as HeatCells })}>{(Object.keys(CELLS_LABEL) as HeatCells[]).map((c) => <option key={c} value={c}>{CELLS_LABEL[c]}</option>)}</select></label>}
        {e.kind === "duel" && !duelHourly(range) && <label className="mrow">Share<select className="s" value={e.avg} onChange={(ev) => onChange({ avg: ev.target.value as DuelAvg })}>{(Object.keys(AVG_LABEL) as DuelAvg[]).map((a) => <option key={a} value={a}>{AVG_LABEL[a]}</option>)}</select></label>}
        {e.kind === "limits" && <label className="mrow">Show<select className="s" value={e.tool ?? ""} onChange={(ev) => onChange({ tool: (ev.target.value || null) as LimitToolId | null })}><option value="">All tools</option>{limitTools.map((t) => <option key={t} value={t}>{TOOL_NAMES[t]}</option>)}</select></label>}
        <div className="mrow">Width<div className="seg sm">{WIDTHS.map((w) => <button key={w} aria-pressed={e.w === w} onClick={() => onChange({ w, keepWidth: true })}>{WIDTH_LABEL[w]}</button>)}</div></div>
        <div className="mrow">Height<div className="seg sm">{HEIGHTS.map(({ h, label }) => <button key={h} aria-pressed={e.h === h} onClick={() => onChange({ h })}>{label}</button>)}</div></div>
        <label className="mrow check"><input type="checkbox" checked={e.hideNames} onChange={() => onChange({ hideNames: !e.hideNames })} />Hide names: colours only</label>
        {e.kind !== "limits" && <label className="mrow check"><input type="checkbox" checked={!!e.pinned} onChange={pin} />Pin to the current selection</label>}
        <hr />
        <button disabled={first} onClick={(ev) => { onMove(-1); close(ev); }}>Move earlier</button>
        <button disabled={last} onClick={(ev) => { onMove(1); close(ev); }}>Move later</button>
        <button className="danger" onClick={onRemove}>Remove</button>
      </div>
    </details>
  );
}

// ------------------------------------------------------------------ widget bodies

/** Widgets that show the present, not a range of history. */
const LIVE = new Set<ElementKind>(["limits", "heartbeat"]);

function LimitsBody({ p, tool }: { p: DashProps; tool: LimitToolId | null }) {
  const lines = limitLines(p.snap, tool ?? undefined);
  const off = (p.snap.settings.hiddenLimits ?? []).some((k) => k.endsWith("/*") && (!tool || sourceTool(k.slice(0, -2) as LimitSourceId) === tool));
  if (!lines.length && (off || limitLines(p.snap, tool ?? undefined, []).length)) return <div className="cempty">Every row here is turned off in Settings, Limits.</div>;
  if (!lines.length) return <div className="cempty">{tool ? `${TOOL_NAMES[tool]} is not` : "No tool with plan limits is"} on this computer yet. The Limits page has the install links.</div>;
  return <div className="wlimits">{lines.map((l) => <ToolLimits key={l.source} snap={p.snap} id={l.tool} source={l.source} account={l.account} now={p.now} compact />)}</div>;
}

function HeartbeatBody({ p, scope, hideNames }: { p: DashProps; scope: Scope; hideNames: boolean }) {
  let from = p.records.length; // records are in time order, so only the last hour is read
  while (from && p.now - p.records[from - 1].ts < 3600e3) from--;
  const hour = p.records.slice(from), mine = hour.filter((r) => inScope(r, scope));
  if (hour.length && !mine.length) return <div className="cempty">No recorded usage in the last hour for this selection.</div>;
  return <Heartbeat records={mine} now={p.now} name={p.name} color={p.color} hideNames={hideNames} />;
}

type Selection = ReturnType<typeof selectShared>;
function Chart({ e, p, pick, scope, range, sel }: { e: DashElement; p: DashProps; pick: Pick; scope: Scope; range: DashRange; sel: Selection }) {
  const prev = e.kind === "kpis" || e.kind === "number" ? sel.prev : null, all = e.kind === "duel" ? p.records : null;
  // A previous period is comparable only when every tool with usage in the selection has history from its start.
  const held = useMemo(() => { const t = new Set<ToolId>(); if (prev) for (const list of [sel.cur, prev]) for (const r of list) t.add(r.tool); return t; }, [sel.cur, prev]);
  const starts = (Object.entries(p.snap.history.earliest) as [ToolId, number | null][]).filter(([t, at]) => at != null && held.has(t));
  const late = starts.filter(([, at]) => at! > sel.P.prevStart).sort((a, b) => b[1]! - a[1]!)[0];
  const comparable = p.snap.history.complete && !late;
  const why = !p.snap.history.complete ? "Still reading history" : late ? `${TOOL_NAMES[late[0]]} history starts ${fmtDayShort(late[1]!)}` : "";

  // A period's buckets change when its start or their number does, so the clock alone draws nothing again. Only the
  // duel looks past its period, for each model's first day.
  const draw = useMemo(() => chart(e, sel, scope, range, p.records, p.now, p.price, comparable, why), [e, sel.cur, prev, sel.P.start, sel.P.buckets.length, scope, range, all, p.price, comparable, why]);
  return useMemo(() => draw({ g: e.group, name: p.name, color: p.color, pick, hide: e.hideNames }), [draw, e, p.name, p.color, pick]);
}

function chart(e: DashElement, sel: Selection, scope: Scope, range: DashRange, records: UsageRecord[], now: number, price: Price, comparable: boolean, why: string): (look: Look) => React.ReactNode {
  // A Short widget has room to name three lines and Other.
  const LIMIT = e.h === 1 ? 3 : 6;
  const { P, cur, prev } = sel, { group, measure } = e, fmt = (v: number) => fmtMeasure(measure, v), by = GROUP_LABEL[group].toLowerCase();
  if (e.kind === "burn") { const b = burn(cur, scope, now, price); return () => <BurnTile b={b} />; }
  if (!cur.length && e.kind !== "kpis" && e.kind !== "number") return () => <div className="cempty">No recorded usage {RANGES[range].label.toLowerCase()}{scopeCount(scope) ? " for this selection" : ""}.</div>;

  // Share, and read and written, draw one bar per day beyond a single day.
  const days = duelHourly(range) ? { P, range } : { P: period(range, "day", now), range: "30d" as const };
  switch (e.kind) {
    case "kpis": { const a = totals(cur, price), b = totals(prev, price); return () => <Kpis cur={a} prev={b} comparable={comparable} why={why} />; }
    case "number": {
      const a = totals(cur, price), b = totals(prev, price), k = measure === "total" ? "tokens" : measure, line = spark(cur, P, measure, price);
      return () => <NumberTile value={k === "cost" && unpricedOnly(a) ? "Unpriced" : fmt(a[k])} label={e.title ? `${MEASURE_LABEL[measure]}, ${RANGES[range].label.toLowerCase()}` : RANGES[range].label} note={k === "cost" && a.unpriced ? leftOut(a.unpriced) : undefined}
        delta={k === "cost" && !costComparable(a, b) ? null : <Delta a={a[k]} b={b[k]} comparable={comparable} why={why} />} spark={line} />;
    }
    case "activity": { const s = series(cur, P, group, measure, price, LIMIT); return (look) => <TimeChart data={{ ...s, range }} fmt={fmt} look={look} aria={`Usage over time, stacked by ${by}`} />; }
    case "share": { const s = series(cur, days.P, group, measure, price, LIMIT); return (look) => <TimeChart data={{ ...s, range: days.range }} share fmt={fmt} look={look} aria={`Share of each ${by} over time`} />; }
    case "mirror": { const m = readWritten(cur, days.P, group, price, LIMIT); return (look) => <TimeChart data={{ ...days, keys: m.keys, vals: m.up, down: m.down }} fmt={fmtTokens} look={look} aria="Tokens read above the line and written below it, on one scale" />; }
    case "duel": {
      const h = duel(records, scope, range, now, group, measure, price, group === "tool" && e.h > 1 ? Infinity : LIMIT);
      return (look) => h ? <DuelChart d={h} m={measure} look={look} range={range} avg={e.avg} /> : <div className="cempty">Head to head needs two {by}s with usage {RANGES[range].label.toLowerCase()}{scopeCount(scope) ? " in this selection" : ""}.</div>;
    }
    case "heatmap": { const h = heat(cur, measure, price, group, LIMIT); return (look) => <HeatmapChart {...h} cells={e.cells} m={measure} look={look} />; }
    case "flow": { const of = (limit: number) => flow(cur, measure, price, limit); return (look) => <FlowChart of={of} m={measure} look={look} />; }
    // Another range, measure, grouping or selection opens on its top rows; new usage alone keeps the full list open.
    case "bars": { const top = parts(cur, group, measure, price, 10), more = () => parts(cur, group, measure, price, Infinity); return (look) => <BarsChart key={JSON.stringify([range, group, measure, scope])} parts={top} more={more} fmt={fmt} look={look} />; }
    case "costmix": { const m = costMix(cur, price); return (look) => <CostMixChart m={m} look={look} />; }
    case "table": { const rows = table(cur, group, price); return (look) => <TableChart rows={rows} g={group} look={look} />; }
  }
  return () => null;
}

// ------------------------------------------------------------------ chart bank

function ChartBank({ d, add, onClose }: { d: Dashboard; add: (e: DashElement) => void; onClose: () => void }) {
  const on = new Set(d.elements.map((e) => e.kind));
  return (
    <Dialog title="Add a chart" wide onClose={onClose}>
      {SECTIONS.map((sec) => (
        <section key={sec} className="banksec">
          <div className="eyebrow">{sec}</div>
          <div className="library">
            {ELEMENT_ORDER.filter((k) => ELEMENTS[k].section === sec).map((k) => (
              <button key={k} className="libitem" onClick={() => add(newElement(k, d.range, k === "limits" ? { h: 2 } : {}))}>
                <svg className="libglyph" viewBox="0 0 48 34" aria-hidden="true">{GLYPH[k]}</svg>
                <b>{ELEMENTS[k].title}{on.has(k) && <span className="badge">On this dashboard</span>}</b>
                <span>{ELEMENTS[k].question}</span>
              </button>
            ))}
          </div>
        </section>
      ))}
    </Dialog>
  );
}

const line = { stroke: "currentColor", fill: "none", strokeWidth: 1.6, strokeLinecap: "round" as const };
const box = (x: number, y: number, width: number, height: number, opacity = 1) => <rect key={`${x} ${y}`} x={x} y={y} width={width} height={height} rx="1.5" fill="currentColor" opacity={opacity} />;
const GLYPH: Record<ElementKind, React.ReactNode> = {
  kpis: <><text x="4" y="27" fontSize="18" fill="currentColor">42</text><path d="M30 10h14M30 18h10M30 26h12" {...line} /></>,
  number: <><text x="2" y="22" fontSize="17" fill="currentColor">1.2M</text><path d="M2 30L16 27L30 29L46 25" {...line} /></>,
  burn: [4, 6, 5, 8, 7, 9, 10, 11, 12].map((h, i) => box(3 + i * 5, 31 - h * 2, 3.5, h * 2, i > 5 ? 0.3 : 1)),
  activity: [8, 16, 11, 22, 14, 26].map((h, i) => <g key={i}>{box(3 + i * 7.4, 31 - h, 5, h * 0.55, 0.4)}{box(3 + i * 7.4, 32 - h * 0.45, 5, h * 0.45)}</g>),
  share: [10, 13, 9, 16, 19, 17].map((h, i) => <g key={i}>{box(3 + i * 7.4, 3, 5, h - 1, 0.35)}{box(3 + i * 7.4, 3 + h, 5, 28 - h)}</g>),
  duel: <><path d="M2 17h44" {...line} opacity={0.4} strokeDasharray="2 3" /><path d="M2 12L10 9L18 11L26 6L46 8" {...line} /><path d="M2 24L10 26L18 25L26 29L46 27" {...line} opacity={0.6} /></>,
  mirror: <>{[6, 10, 8, 13, 9, 12].map((h, i) => <g key={i}>{box(3 + i * 7.4, 20 - h, 5, h)}{box(3 + i * 7.4, 22, 5, h / 2, 0.45)}</g>)}</>,
  heatmap: Array.from({ length: 21 }, (_, i) => box(2 + (i % 7) * 6.4, 4 + Math.floor(i / 7) * 9, 5, 7, [0.15, 0.6, 0.3, 0.9, 0.2, 0.5, 0.75][(i * 3) % 7])),
  bars: [40, 30, 22, 14].map((w, i) => box(2, 3 + i * 7.5, w, 5, 1 - i * 0.18)),
  flow: <>{box(2, 4, 4, 12)}{box(2, 20, 4, 10)}{box(42, 6, 4, 22)}<path d="M6 6C24 6 24 8 42 8V20C24 20 24 16 6 16ZM6 21C24 21 24 21 42 21V27C24 27 24 30 6 30Z" fill="currentColor" opacity=".3" /></>,
  costmix: <>{box(2, 1, 18, 3, 0.55)}{[42, 26, 12, 4].map((w, i) => box(2, 7 + i * 6.5, w, 4.5, 1 - i * 0.18))}</>,
  table: <><rect x="2" y="5" width="44" height="24" rx="3" {...line} /><path d="M2 13h44M2 21h44M18 5v24" {...line} /></>,
  limits: [34, 22, 40].map((w, i) => <g key={i}>{box(2, 6 + i * 9, 44, 4, 0.2)}{box(2, 6 + i * 9, w, 4)}</g>),
  heartbeat: <path d="M2 18H14L18 8L24 28L29 13L32 18H46" {...line} />,
};
