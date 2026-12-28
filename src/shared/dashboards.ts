// Named dashboards: a scope (tools, models, projects; empty means all) and a grid of widgets. Each widget has
// its own date range and size, and follows the dashboard's scope unless it is pinned to its own.
import { LIMIT_TOOLS, TOOL_IDS, type DashRange, type LimitToolId, type ToolId } from "./types";

export type ElementKind =
  | "kpis" | "number" | "burn"
  | "activity" | "share" | "duel" | "mirror" | "heatmap"
  | "bars" | "flow" | "costmix"
  | "table" | "limits" | "heartbeat";
export type GroupDim = "model" | "project" | "tool";
export type ElementMeasure = "total" | "output" | "cost";
/** Week × hour cells: stacked colour layers per series, a dot per series, or one shade of the total. */
export type HeatCells = "layers" | "dots" | "shade";
/** Head to head on day ranges: each day's own share, or the share over the 7 days ending with it. */
export type DuelAvg = "day" | "week";
/** Width in columns of a 12-column grid, and height in rows: 1 Short, 2 Medium, 3 Tall. */
export type ElWidth = 3 | 4 | 6 | 8 | 12;
export type ElHeight = 1 | 2 | 3;
export const WIDTHS: ElWidth[] = [3, 4, 6, 8, 12];
export const HEIGHTS: { h: ElHeight; label: string }[] = [{ h: 1, label: "Short" }, { h: 2, label: "Medium" }, { h: 3, label: "Tall" }];

export interface Scope { tools: ToolId[]; models: string[]; projects: string[] }
export interface DashElement {
  id: string;
  kind: ElementKind;
  w: ElWidth;
  h: ElHeight;
  /** Saved place on the grid: column 0 to 11 and row, from the top left. A dropped widget stays where it is dropped. */
  x: number;
  y: number;
  range: DashRange;
  /** Series for charts that split by one dimension. */
  group: GroupDim;
  measure: ElementMeasure;
  /** Set when pinned: this element keeps its own scope while the dashboard's changes. */
  pinned: Scope | null;
  /** Legends and labels off: colours only. */
  hideNames: boolean;
  /** Limits widget: one tool, or null for all. */
  tool: LimitToolId | null;
  /** A name of its own, kept from a chart built by hand up to 0.5.93; null shows the chart's name. */
  title: string | null;
  cells: HeatCells;
  avg: DuelAvg;
  /** Width set by hand: a wide window's side-by-side display never narrows it. */
  keepWidth: boolean;
  /** Written for 0.3, which reads only `wide`; ignored on read when `w` is present. */
  wide?: boolean;
}
export interface Dashboard {
  id: string; name: string;
  /** Range given to new widgets. 0.3 read it as the page range. */
  range: DashRange;
  scope: Scope; elements: DashElement[]; updatedAt: number;
}
export type Section = "Totals" | "Over time" | "Mix" | "Detail" | "Limits and live";
export const SECTIONS: Section[] = ["Totals", "Over time", "Mix", "Detail", "Limits and live"];

interface Spec { title: string; question: string; section: Section; groups: GroupDim[]; measures: ElementMeasure[]; w: ElWidth; h: ElHeight; ranged: boolean }
const ALL_G: GroupDim[] = ["model", "project", "tool"], TOOL_FIRST: GroupDim[] = ["tool", "model", "project"], ALL_M: ElementMeasure[] = ["total", "output", "cost"];

/** One plain line under each chart's title: what the chart shows and what it is good for. */
export const ABOUT: Record<ElementKind, string> = {
  kpis: "Total tokens, estimated cost and responses for the range, with the change from the period before.",
  number: "One measure as a large number, with its trend across the range.",
  burn: "This month's estimated cost so far and where it lands at the current pace.",
  activity: "Usage in each stretch of time, stacked by who used it: gaps are quiet times, tall bars are busy ones.",
  share: "Each part of the whole per day, to see how the mix shifts. A day with nothing recorded stays empty.",
  duel: "Each line's share of the total. Above 50% a line has more than all the others together; a dashed line marks a model's first day in your history.",
  mirror: "Tokens read (uncached input and cache reads) above the line and tokens written (output and cache writes) below it, on one scale.",
  heatmap: "Days of the week against hours of the day: stronger colour means busier, and the bands show who.",
  bars: "Leaders ranked as bars, longest first, with the gap between them.",
  flow: "How each project's usage flows into the models that served it.",
  costmix: "Estimated cost of each kind of token, and the blended price per million tokens, over priced responses.",
  table: "The exact numbers behind the charts, with how much input came from cache and how large a response usually is.",
  limits: "How much of each plan limit is left and when it resets.",
  heartbeat: "Which models recorded a response in the last 5 minutes.",
};

/** Each element answers one question. */
export const ELEMENTS: Record<ElementKind, Spec> = {
  kpis: { title: "Totals", question: "How much, in this range?", section: "Totals", groups: [], measures: [], w: 12, h: 1, ranged: true },
  number: { title: "Big number", question: "One number, and its trend", section: "Totals", groups: [], measures: ALL_M, w: 3, h: 1, ranged: true },
  burn: { title: "Cost burn", question: "Where will this month's estimated cost land?", section: "Totals", groups: [], measures: [], w: 4, h: 1, ranged: false },
  activity: { title: "Usage over time", question: "When was usage high, and whose was it?", section: "Over time", groups: ALL_G, measures: ALL_M, w: 12, h: 2, ranged: true },
  share: { title: "Share over time", question: "How does the mix shift?", section: "Over time", groups: ALL_G, measures: ALL_M, w: 6, h: 2, ranged: true },
  duel: { title: "Head to head", question: "Who holds what share, and did a new model change it?", section: "Over time", groups: TOOL_FIRST, measures: ALL_M, w: 12, h: 3, ranged: true },
  mirror: { title: "Read and written", question: "How much is read, and how much written?", section: "Over time", groups: TOOL_FIRST, measures: [], w: 12, h: 2, ranged: true },
  heatmap: { title: "Week × hour", question: "When is activity concentrated, and by whom?", section: "Over time", groups: ALL_G, measures: ALL_M, w: 6, h: 2, ranged: true },
  bars: { title: "Ranking", question: "Who leads, and by how much?", section: "Mix", groups: ["project", "model", "tool"], measures: ["cost", "total", "output"], w: 6, h: 2, ranged: true },
  flow: { title: "Project → model flow", question: "Which projects feed each model?", section: "Mix", groups: [], measures: ALL_M, w: 12, h: 2, ranged: true },
  costmix: { title: "Cost by token type", question: "Which kind of token costs the most?", section: "Mix", groups: [], measures: [], w: 6, h: 2, ranged: true },
  table: { title: "Exact table", question: "What are the exact numbers?", section: "Detail", groups: ALL_G, measures: [], w: 12, h: 2, ranged: true },
  limits: { title: "Limits", question: "How much is left?", section: "Limits and live", groups: [], measures: [], w: 4, h: 1, ranged: false },
  heartbeat: { title: "Heartbeat", question: "Which models are working right now?", section: "Limits and live", groups: [], measures: [], w: 4, h: 1, ranged: false },
};
export const ELEMENT_ORDER = Object.keys(ELEMENTS) as ElementKind[];
export const MEASURE_LABEL: Record<ElementMeasure, string> = { total: "All tokens", output: "Output tokens", cost: "Est. cost" };
export const GROUP_LABEL: Record<GroupDim, string> = { model: "Model", project: "Project", tool: "Provider" };
export const CELLS_LABEL: Record<HeatCells, string> = { layers: "Colour layers", dots: "Colour dots", shade: "One shade" };
export const AVG_LABEL: Record<DuelAvg, string> = { day: "Daily", week: "7-day average" };
/** Head to head draws a single day by the hour, and averages only day ranges. */
export const duelHourly = (range: DashRange) => range === "24h" || range === "today";
export const averages = (e: DashElement, range: DashRange) => e.kind === "duel" && e.avg === "week" && !duelHourly(range);
export const aboutOf = (e: DashElement, range: DashRange) => ABOUT[e.kind] + (averages(e, range) ? " Averaged over 7 days." : "");

export const emptyScope = (): Scope => ({ tools: [], models: [], projects: [] });
export const newId = (p: string) => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function newElement(kind: ElementKind, range: DashRange = "7d", extra: Partial<DashElement> = {}): DashElement {
  const s = ELEMENTS[kind];
  const e: DashElement = { id: newId("e"), kind, w: s.w, h: s.h, x: 0, y: 0, range, group: s.groups[0] ?? "model", measure: s.measures[0] ?? "total", pinned: null, hideNames: false, tool: null, title: null, cells: "layers", avg: "week", keepWidth: false, ...extra };
  return { ...e, wide: e.w === 12 };
}

export function defaultDashboard(name = "Overview", id = newId("d")): Dashboard {
  const els: [ElementKind, Partial<DashElement>?][] = [["kpis"], ["activity"], ["heatmap"], ["bars"], ["flow"], ["table"]];
  return { id, name, range: "7d", scope: emptyScope(), updatedAt: Date.now(), elements: placeInOrder(els.map(([k, x]) => newElement(k, "7d", x))) };
}

/** The saved dashboards, or Overview with a fixed id when none are saved. */
export function loadDashboards(saved: unknown): Dashboard[] {
  const list = cleanDashboards(saved);
  return list.length ? list : [defaultDashboard("Overview", "overview")];
}

/** Starting dashboards offered at first run and by New. Each is an ordinary dashboard the person can change. */
export const STARTERS: { id: string; name: string; description: string; make: () => Dashboard }[] = [
  { id: "overview", name: "Overview", description: "Totals, activity, busy hours, leading projects, project flow and the exact numbers.", make: () => defaultDashboard("Overview") },
  { id: "live", name: "Live", description: "Limits, the heartbeat of working models and today's activity: for a screen left open.", make: () => starter("Live", [["limits", "7d", { w: 4, h: 2 }], ["heartbeat", "7d", { w: 4, h: 2 }], ["number", "today", { w: 4, h: 1 }], ["number", "today", { w: 4, h: 1, measure: "cost" }], ["activity", "24h", { w: 12, h: 2, group: "tool" }]]) },
  { id: "wide", name: "Wide", description: "Every limit down the left and the week's charts beside it: for a landscape screen left open.", make: () => starter("Wide", [["limits", "7d", { w: 4, h: 3, keepWidth: true }], ["heatmap", "7d", { w: 4, h: 1 }], ["bars", "7d", { w: 4, h: 1, group: "project", measure: "cost" }], ["activity", "7d", { w: 4, h: 1 }], ["share", "7d", { w: 4, h: 1 }], ["mirror", "7d", { w: 8, h: 1 }]]) },
  { id: "providers", name: "Providers", description: "Claude, Codex and Muse across a day, a week and a month.", make: () => starter("Providers", [["heatmap", "7d", { group: "tool" }], ["share", "30d", { group: "tool" }], ["mirror", "30d"], ["activity", "7d", { group: "tool" }], ["duel", "month", { h: 2 }]]) },
  { id: "cost", name: "Cost", description: "Where this month's estimated cost lands, and which projects drive it.", make: () => starter("Cost", [["burn", "month"], ["number", "30d", { measure: "cost" }], ["number", "30d", { w: 4 }], ["bars", "30d"], ["share", "30d", { group: "tool", measure: "cost" }], ["costmix", "30d"], ["table", "30d", { group: "model" }]]) },
];
const MAX_DASHBOARDS = 50;
export const FULL_MESSAGE = `You have ${MAX_DASHBOARDS} dashboards, the most Toolstat keeps. Delete one to add another.`;
export const isFull = (list: Dashboard[]) => list.length >= MAX_DASHBOARDS;
export const addDashboard = (list: Dashboard[], d: Dashboard): Dashboard[] | null => (isFull(list) ? null : [...list, d]);
/** A dashboard from New: empty, or a starter's charts under the chosen name. */
export function newDashboard(name: string, starterId: string | null): Dashboard {
  const s = STARTERS.find((x) => x.id === starterId);
  return s ? { ...s.make(), name } : { ...defaultDashboard(name), elements: [] };
}

function starter(name: string, els: [ElementKind, DashRange, Partial<DashElement>?][]): Dashboard {
  return { id: newId("d"), name, range: "7d", scope: emptyScope(), updatedAt: Date.now(), elements: placeInOrder(els.map(([k, r, x]) => newElement(k, r, x))) };
}

/**
 * Place widgets in order on a grid of `cols` columns: each takes the first free spot from the top left where
 * it fits (the same rule as CSS grid's dense flow), so the layout is known before drawing.
 */
export function pack(items: { w: number; h: number }[], cols: number): { c: number; r: number; w: number }[] {
  const used: boolean[][] = [];
  const free = (r: number, c: number, w: number, h: number) => {
    for (let y = r; y < r + h; y++) for (let x = c; x < c + w; x++) if (used[y]?.[x]) return false;
    return true;
  };
  return items.map(({ w: w0, h }) => {
    const w = Math.min(cols, w0);
    for (let r = 0; ; r++) for (let c = 0; c + w <= cols; c++) {
      if (!free(r, c, w, h)) continue;
      for (let y = r; y < r + h; y++) { used[y] ??= []; for (let x = c; x < c + w; x++) used[y][x] = true; }
      return { c, r, w };
    }
  });
}

/** Lays widgets out in list order with pack(): 0.4 boards (order only, no places), bad saved places, Move earlier and later. */
export function placeInOrder<T extends { w: number; h: number; x: number; y: number }>(els: T[]): T[] {
  const placed = pack(els, 12);
  return els.map((e, k) => ({ ...e, x: placed[k].c, y: placed[k].r }));
}

/** Saved places are usable when every widget sits whole inside 12 columns and none overlap. */
function placesOk(els: DashElement[]): boolean {
  const ok = (e: DashElement) => Number.isInteger(e.x) && Number.isInteger(e.y) && e.x >= 0 && e.x + e.w <= 12 && e.y >= 0 && e.y < 1000;
  return els.every((a, k) => ok(a) && els.slice(k + 1).every((b) => a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y));
}

export const RANGE_IDS: DashRange[] = ["24h", "7d", "30d", "90d", "today", "week", "month"];
const TOOLS: ToolId[] = TOOL_IDS;
const strs = (v: unknown, max = 200): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length <= 2000).slice(0, max) : []);
function cleanScope(v: any): Scope {
  return { tools: strs(v?.tools).filter((t): t is ToolId => (TOOLS as string[]).includes(t)), models: strs(v?.models), projects: strs(v?.projects) };
}
const title = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 60) : null);

/** Charts that were cut, and the chart that answers each one's question now. */
const REPLACED: Record<string, { kind: ElementKind; group?: GroupDim }> = {
  ridges: { kind: "activity" }, stream: { kind: "activity" }, cumulative: { kind: "activity" }, calendar: { kind: "activity" },
  bump: { kind: "share" }, ring: { kind: "share" }, hourarea: { kind: "heatmap" }, treemap: { kind: "flow" }, donut: { kind: "bars" },
  cache: { kind: "table" }, histogram: { kind: "table" }, perresp: { kind: "table", group: "model" }, swarm: { kind: "table", group: "model" }, box: { kind: "table", group: "model" },
};
const BUILT: Record<string, ElementKind> = { bars: "bars", ring: "bars", area: "activity", line: "activity", table: "table" };
const replaced = (e: any) => (e?.kind === "custom" ? { ...e, kind: Object.hasOwn(BUILT, e.form) ? BUILT[e.form] : "bars" } : Object.hasOwn(REPLACED, e?.kind) ? { ...e, ...REPLACED[e.kind] } : e);

/** The charts one dashboard keeps. */
export const MAX_CHARTS = 40;

/** Every widget of a saved board; a replacement that would repeat a chart already on it shows each line's share instead. */
function cleanElements(list: unknown, pageRange: DashRange): DashElement[] {
  const saved: any[] = Array.isArray(list) ? list.slice(0, MAX_CHARTS) : [];
  const out = saved.map((e) => ({ old: e, now: cleanElement(replaced(e), pageRange) })).filter((x): x is { old: any; now: DashElement } => !!x.now);
  const draws = (e: DashElement) => JSON.stringify([e.kind, e.range, e.group, e.measure, e.pinned]);
  return out.map(({ old, now }, i) => (now.kind === "activity" && old.kind !== now.kind && out.some((o, j) => j !== i && (j < i || o.old.kind === "activity") && draws(o.now) === draws(now)) ? { ...now, kind: "share" } : now));
}

/** One widget from disk or the page; 0.3 widgets take the dashboard's range and Half or Wide. */
function cleanElement(e: any, pageRange: DashRange): DashElement | null {
  if (!e || typeof e.id !== "string" || !Object.hasOwn(ELEMENTS, e.kind)) return null;
  const kind = e.kind as ElementKind, spec = ELEMENTS[kind], { groups, measures } = spec;
  const w: ElWidth = WIDTHS.includes(e.w) ? e.w : e.wide ? 12 : e.w === undefined && spec.w < 6 ? spec.w : 6;
  const out: DashElement = {
    id: e.id, kind, w, h: [1, 2, 3].includes(e.h) ? e.h : spec.h, x: e.x, y: e.y,
    range: RANGE_IDS.includes(e.range) ? e.range : pageRange,
    group: groups.includes(e.group) ? e.group : groups[0] ?? "model",
    measure: measures.includes(e.measure) ? e.measure : measures[0] ?? "total",
    pinned: e.pinned ? cleanScope(e.pinned) : null,
    hideNames: !!e.hideNames, tool: LIMIT_TOOLS.includes(e.tool) ? e.tool : null,
    title: title(e.title),
    cells: (["layers", "dots", "shade"] as HeatCells[]).includes(e.cells) ? e.cells : "layers",
    avg: e.avg === "day" ? "day" : "week",
    keepWidth: !!e.keepWidth,
  };
  return { ...out, wide: out.w === 12 };
}

/** Accept only well-formed dashboards from disk or the page; drop anything else rather than fail. */
export function cleanDashboards(list: unknown): Dashboard[] {
  if (!Array.isArray(list)) return [];
  const out: Dashboard[] = [];
  const ids = new Set<string>();
  for (const d of list.slice(0, MAX_DASHBOARDS)) {
    if (!d || typeof d !== "object" || typeof d.id !== "string" || ids.has(d.id) || typeof d.name !== "string" || !d.name.trim()) continue;
    ids.add(d.id);
    const range: DashRange = RANGE_IDS.includes(d.range) ? d.range : "7d";
    const elements = cleanElements(d.elements, range);
    // 0.4 boards saved order only; a board with a missing, outside or overlapping place is laid out again in its saved order.
    out.push({ id: d.id, name: d.name.trim().slice(0, 60), range, scope: cleanScope(d.scope), elements: placesOk(elements) ? elements : placeInOrder(elements), updatedAt: typeof d.updatedAt === "number" ? d.updatedAt : 0 });
  }
  return out;
}
