// Data for dashboard elements. Pure functions over normalized records: no screen code, so tests can drive them.
// Every chart uses one conserved measure; unpriced records count toward cost as unknown, never as $0.
import { duelHourly, type Dashboard, type DashElement, type DuelAvg, type ElementMeasure, type GroupDim, type Scope } from "./dashboards";
import { HARNESS, nextProjectColor } from "./colors";
import { costOf, costParts } from "./pricing";
import { addDays, D, floorDay, floorMonth, OTHER, period, totalOf, UNATTRIBUTED, type Period } from "./query";
import { TOOLS } from "./tool-table";
import { TOOL_IDS, type DashRange, type Interval, type ModelPrice, type TokenType, type ToolId, type UsageRecord } from "./types";
import { addedSince } from "./wire";

export type Price = (model: string) => ModelPrice | null;

/** Hourly up to a week, so overlapping rhythms are visible; daily beyond. */
export const intervalFor = (range: DashRange): Interval => (range === "24h" || range === "7d" || range === "today" || range === "week" ? "hour" : "day");

export const scopeOf = (d: Dashboard, e: DashElement): Scope => e.pinned ?? d.scope;

export function inScope(r: UsageRecord, s: Scope): boolean {
  return (!s.tools.length || s.tools.includes(r.tool)) && (!s.models.length || s.models.includes(r.model)) && (!s.projects.length || s.projects.includes(r.project ?? UNATTRIBUTED));
}

export const keyOf = (r: UsageRecord, g: GroupDim): string => (g === "model" ? r.model : g === "tool" ? r.tool : r.project ?? UNATTRIBUTED);

/** A record's value; null when it cannot be measured (cost of an unpriced model). */
export function valueOf(r: UsageRecord, m: ElementMeasure, price: Price): number | null {
  return m === "cost" ? costOf(r, price(r.model)) : m === "output" ? r.output : totalOf(r);
}

interface Cell { sum: number; known: number; unknown: number }
const newCell = (): Cell => ({ sum: 0, known: 0, unknown: 0 });
const fold = (cells: Cell[]): Cell => cells.reduce((a, c) => ({ sum: a.sum + c.sum, known: a.known + c.known, unknown: a.unknown + c.unknown }), newCell());
const cellsOf = (n: number) => Array.from({ length: n }, newCell);
function addTo(c: Cell, v: number | null) {
  if (v == null) c.unknown++;
  else { c.sum += v; c.known++; }
}
const cellValue = (c: Cell): number | null => (c.known ? c.sum : c.unknown ? null : 0);
const unpack = (grid: Cell[][]) => ({ vals: grid.map((row) => row.map(cellValue)), unpriced: grid.map((row) => row.map((c) => c.unknown)) });

/** Records of a range (and the same-length period before it) inside a scope. */
export function select(records: UsageRecord[], s: Scope, range: DashRange, now: number) {
  return scan(records, s, range, now).sel;
}

/** The clock reading at which the previous period, as long as the current one, first reaches back to `ts`. */
const reachesBackAt = (P: Period, ts: number) => 2 * P.start - 1 - ts;
/** With one period start a clock move only adds records to a list, so a list of the same length is the same list. */
const unlessGrown = <T>(was: T[], now: T[]) => (now.length === was.length ? was : now);

/** select, and the first clock reading at which either list can change. */
function scan(records: UsageRecord[], s: Scope, range: DashRange, now: number) {
  const P = period(range, intervalFor(range), now);
  const cur: UsageRecord[] = [], prev: UsageRecord[] = [];
  let nextAhead = Infinity, newestBefore = -Infinity;
  for (const r of records) {
    if (!inScope(r, s)) continue;
    if (r.ts >= P.start && r.ts < P.end) cur.push(r);
    else if (r.ts >= P.prevStart && r.ts < P.prevEnd) prev.push(r);
    else if (r.ts >= P.end) nextAhead = Math.min(nextAhead, r.ts);
    else newestBefore = Math.max(newestBefore, r.ts);
  }
  return { sel: { P, cur, prev }, until: Math.min(nextAhead, reachesBackAt(P, newestBefore)) };
}

/**
 * select, keeping the last lists while they cannot change (the same records, scope, range and start, and the clock moved
 * forward short of the next change) and reading only the new records when the history grew at its end.
 */
export function selector() {
  let last: { records: UsageRecord[]; s: Scope; range: DashRange; now: number; until: number; sel: ReturnType<typeof select> } | null = null;
  return (records: UsageRecord[], s: Scope, range: DashRange, now: number) => {
    const alike = !!last && last.s === s && last.range === range;
    if (alike && now >= last!.now && now < last!.until) {
      const P = period(range, intervalFor(range), now), added = P.start === last!.sel.P.start ? addedSince(last!.records, records) : null;
      if (added) {
        const mine = added.filter((r) => inScope(r, s)), fresh = mine.filter((r) => r.ts >= P.start && r.ts < P.end);
        if (mine.every((r) => r.ts >= P.start)) {
          const sel = { P, cur: fresh.length ? last!.sel.cur.concat(fresh) : last!.sel.cur, prev: last!.sel.prev };
          last = { ...last!, records, now, until: mine.reduce((a, r) => (r.ts >= P.end ? Math.min(a, r.ts) : a), last!.until), sel };
          return sel;
        }
      }
    }
    const { sel, until } = scan(records, s, range, now);
    if (alike && last!.records === records && sel.P.start === last!.sel.P.start) {
      sel.cur = unlessGrown(last!.sel.cur, sel.cur);
      sel.prev = unlessGrown(last!.sel.prev, sel.prev);
    }
    last = { records, s, range, now, until, sel };
    return sel;
  };
}

const shared = new WeakMap<Scope, Partial<Record<DashRange, ReturnType<typeof selector>>>>();
/** select, read once for every widget that shows the same selection and range. */
export const selectShared: typeof select = (records, s, range, now) => {
  let by = shared.get(s);
  if (!by) shared.set(s, (by = {}));
  return (by[range] ??= selector())(records, s, range, now);
};

/** Every model (with the tool whose family colours it) and project in the history, models in the order they first appeared. */
export interface Seen { models: ReadonlyMap<string, ToolId>; projects: readonly string[] }
/** Reads the whole history once, then only new records; the result stays the same object until a new name appears. */
export function seenIn(): (records: UsageRecord[]) => Seen {
  let last: UsageRecord[] | null = null, models = new Map<string, ToolId>(), projects = new Set<string>(), seen: Seen = { models, projects: [] };
  return (records) => {
    if (records === last) return seen;
    const added = last && addedSince(last, records);
    if (!added) { models = new Map(); projects = new Set(); }
    let news = !added;
    for (const r of added ?? records) {
      const was = models.get(r.model);
      // One tool per model in a fixed order, a harness only when no maker's own tool ran it, so its family never depends on which record came first.
      if (!was || (!HARNESS.has(r.tool) && (HARNESS.has(was) || TOOL_IDS.indexOf(r.tool) < TOOL_IDS.indexOf(was)))) { if (was !== r.tool) { models.set(r.model, r.tool); news = true; } }
      if (r.project && !projects.has(r.project)) { projects.add(r.project); news = true; }
    }
    last = records;
    if (news) seen = { models: new Map(models), projects: [...projects].sort() };
    return seen;
  };
}

/** A colour per project, given in the order they first appeared (nextProjectColor); reads only new records after the first time. */
export function projectColors(): (records: UsageRecord[]) => ReadonlyMap<string, string> {
  let last: UsageRecord[] | null = null, given = new Map<string, string>(), lastUse = new Map<string, number>();
  return (records) => {
    if (records === last) return given;
    const added = last && addedSince(last, records);
    let next = added ? given : new Map<string, string>();
    if (!added) lastUse = new Map();
    for (const { project, ts } of added ?? records) {
      if (!project) continue;
      let color = next.get(project);
      if (!color) {
        if (next === given) next = new Map(given);
        next.set(project, (color = nextProjectColor(project, lastUse)));
      }
      lastUse.set(color, ts);
    }
    last = records;
    return (given = next);
  };
}

export interface Totals { tokens: number; output: number; cacheRead: number; cost: number; unpriced: number; responses: number }
export function totals(recs: UsageRecord[], price: Price): Totals {
  const t: Totals = { tokens: 0, output: 0, cacheRead: 0, cost: 0, unpriced: 0, responses: recs.length };
  for (const r of recs) {
    t.tokens += totalOf(r); t.output += r.output; t.cacheRead += r.cacheRead ?? 0;
    const c = costOf(r, price(r.model));
    if (c == null) t.unpriced++; else t.cost += c;
  }
  return t;
}

/** Keys ranked by value, largest first, then keys with no value (wholly unpriced); the rest folded into OTHER. */
export function rank(recs: UsageRecord[], g: GroupDim, m: ElementMeasure, price: Price, limit: number): { keys: string[]; cells: Map<string, Cell> } {
  const cells = new Map<string, Cell>();
  for (const r of recs) {
    const k = keyOf(r, g);
    let c = cells.get(k);
    if (!c) cells.set(k, (c = newCell()));
    addTo(c, valueOf(r, m, price));
  }
  const order = (c: Cell) => cellValue(c) ?? -1;
  const sorted = [...cells.entries()].sort((a, b) => order(b[1]) - order(a[1]) || (a[0] < b[0] ? -1 : 1));
  const keys = sorted.slice(0, limit).map(([k]) => k);
  if (sorted.length <= limit) return { keys, cells };
  cells.set(OTHER, fold(sorted.slice(limit).map(([, c]) => c)));
  return { keys: [...keys, OTHER], cells };
}

/** The last start at or before `ts`. */
const indexAt = (starts: readonly number[], ts: number) => {
  let lo = 0, hi = starts.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= ts) lo = mid; else hi = mid - 1; }
  return lo;
};
const startsOf = (P: Period) => P.buckets.map((b) => b.t);

export interface SeriesSet { P: Period; keys: string[]; vals: (number | null)[][]; unpriced: number[][] }
/**
 * One value per bucket per series, and how many of its responses are unpriced. Buckets with no records are
 * measured zeros; buckets with only unpriced responses are null.
 */
export function series(recs: UsageRecord[], P: Period, g: GroupDim, m: ElementMeasure, price: Price, limit: number): SeriesSet {
  const { keys } = rank(recs, g, m, price, limit);
  const idx = new Map(keys.map((k, i) => [k, i]));
  const grid = keys.map(() => cellsOf(P.buckets.length)), starts = startsOf(P);
  for (const r of recs) {
    const i = idx.get(keyOf(r, g)) ?? idx.get(OTHER);
    if (i == null) continue;
    addTo(grid[i][indexAt(starts, r.ts)], valueOf(r, m, price));
  }
  return { P, keys, ...unpack(grid) };
}

export interface HeatSet { grid: (number | null)[][]; unpriced: number[][]; max: number; keys: string[]; parts: (number | null)[][][] }
/** Local weekday (Monday first) by hour, summed over the range, and the same split by series (the tail folded into OTHER) for coloured cells. */
export function heat(recs: UsageRecord[], m: ElementMeasure, price: Price, g: GroupDim = "model", limit = 6): HeatSet {
  const all = Array.from({ length: 7 }, () => cellsOf(24));
  const { keys } = rank(recs, g, m, price, limit);
  const idx = new Map(keys.map((k, i) => [k, i]));
  const by = keys.map(() => Array.from({ length: 7 }, () => cellsOf(24)));
  for (const r of recs) {
    const d = new Date(r.ts), row = (d.getDay() + 6) % 7, col = d.getHours(), v = valueOf(r, m, price);
    addTo(all[row][col], v);
    const i = idx.get(keyOf(r, g)) ?? idx.get(OTHER);
    if (i != null) addTo(by[i][row][col], v);
  }
  const { vals: grid, unpriced } = unpack(all);
  let max = 0;
  for (const v of grid) for (const x of v) if (x != null && x > max) max = x;
  return { grid, unpriced, max, keys, parts: by.map((s) => unpack(s).vals) };
}

/**
 * Wholly unpriced keys rank last, so a limit folds them into OTHER, where a cost chart could not name them. The
 * `most` with the most responses keep a node of their own; more would leave the priced ones no room.
 */
function unfoldUnpriced(r: { keys: string[]; cells: Map<string, Cell> }, most: number) {
  const other = r.cells.get(OTHER), whole = (k: string) => k !== OTHER && cellValue(r.cells.get(k)!) === null, count = (k: string) => r.cells.get(k)!.unknown;
  if (!other) return r;
  const kept = r.keys.filter((k) => !whole(k)), named = r.keys.filter(whole);
  const out = [...r.cells.keys()].filter(whole).sort((a, b) => count(b) - count(a) || (a < b ? -1 : 1)).slice(0, Math.max(most, named.length));
  for (const k of named) other.unknown += count(k);
  for (const k of out) other.unknown -= count(k);
  return { keys: [...kept, ...out], cells: r.cells };
}

/** `value` is the priced part and `unpriced` counts the responses left out; a wholly unpriced node has value 0. */
export interface FlowNode { key: string; value: number; unpriced: number }
export interface Flow { left: FlowNode[]; right: FlowNode[]; links: { from: string; to: string; value: number; unpriced: number }[]; total: number; unpriced: number }
/** Project to model, with the smaller ones folded into OTHER on each side. The priced total is conserved. */
export function flow(recs: UsageRecord[], m: ElementMeasure, price: Price, limit = 6): Flow {
  const lp = rank(recs, "project", m, price, limit), rm = unfoldUnpriced(rank(recs, "model", m, price, limit), Math.ceil(limit / 2));
  const L = new Set(lp.keys), R = new Set(rm.keys);
  const links = new Map<string, Cell>();
  for (const r of recs) {
    const v = valueOf(r, m, price);
    if (v === 0) continue;
    const a = L.has(keyOf(r, "project")) ? keyOf(r, "project") : OTHER, b = R.has(r.model) ? r.model : OTHER;
    let c = links.get(`${a}\u0000${b}`);
    if (!c) links.set(`${a}\u0000${b}`, (c = newCell()));
    addTo(c, v);
  }
  const side = (keys: string[], cells: Map<string, Cell>) => keys.map((key) => ({ key, value: cells.get(key)!.sum, unpriced: cells.get(key)!.unknown })).filter((n) => n.value || n.unpriced);
  const all = [...links.values()];
  return {
    left: side(lp.keys, lp.cells), right: side(rm.keys, rm.cells),
    total: all.reduce((a, c) => a + c.sum, 0), unpriced: all.reduce((a, c) => a + c.unknown, 0),
    links: [...links.entries()].map(([k, c]) => { const [from, to] = k.split("\u0000"); return { from, to, value: c.sum, unpriced: c.unknown }; }).sort((a, b) => b.value - a.value || b.unpriced - a.unpriced),
  };
}

/** Grok records a whole turn and Hermes a whole session per record: not one response each, so not in response sizes. */
const oneCall = (r: UsageRecord) => !TOOLS[r.tool].sums;

/**
 * cacheRead is null when no response in the row reports it, and cost when none is priced; each counts what it leaves out.
 * cacheShare is cache reads over all input, among the responses that report both. `typical` and `large` are the median
 * and 95th percentile of tokens in one response; null when the row holds only whole turns or sessions.
 */
export interface TableRow { key: string; tokens: number; output: number; cacheRead: number | null; cacheUnreported: number; cacheShare: number | null; typical: number | null; large: number | null; cost: number | null; unpriced: number; responses: number; share: number }
export function table(recs: UsageRecord[], g: GroupDim, price: Price): TableRow[] {
  const by = new Map<string, { key: string; tokens: number; output: number; cache: Cell; hit: number; read: number; sizes: number[]; cost: Cell; responses: number }>();
  let all = 0;
  for (const r of recs) {
    const k = keyOf(r, g);
    let row = by.get(k);
    if (!row) by.set(k, (row = { key: k, tokens: 0, output: 0, cache: newCell(), hit: 0, read: 0, sizes: [], cost: newCell(), responses: 0 }));
    const t = totalOf(r);
    row.tokens += t; row.output += r.output; row.responses++;
    addTo(row.cache, r.cacheRead); addTo(row.cost, costOf(r, price(r.model)));
    if (r.cacheRead != null && !r.inputUnsplit) { row.hit += r.cacheRead; row.read += r.cacheRead + r.input; }
    if (oneCall(r)) row.sizes.push(t);
    all += t;
  }
  return [...by.values()].map(({ cache, hit, read, sizes, cost, ...r }) => {
    sizes.sort((a, b) => a - b);
    const at = (f: number) => sizes[Math.round(f * (sizes.length - 1))] ?? null;
    return { ...r, cacheRead: cellValue(cache), cacheUnreported: cache.unknown, cacheShare: read ? hit / read : null, typical: at(0.5), large: at(0.95), cost: cellValue(cost), unpriced: cost.unknown, share: all ? r.tokens / all : 0 };
  }).sort((a, b) => b.tokens - a.tokens);
}

/**
 * Options for the selection panel, with token totals in range. Models narrow to the selected tools, and
 * projects to the selected tools and models, so each list shows what can still match. Selected keys stay.
 */
export function facets(records: UsageRecord[], range: DashRange, now: number, s: Scope = { tools: [], models: [], projects: [] }) {
  const P = period(range, intervalFor(range), now);
  const add = (m: Map<string, number>, k: string, v: number) => m.set(k, (m.get(k) ?? 0) + v);
  const tool = new Map<string, number>(), model = new Map<string, number>(), project = new Map<string, number>();
  for (const r of records) {
    if (r.ts < P.start || r.ts >= P.end) continue;
    const t = totalOf(r);
    const toolOk = !s.tools.length || s.tools.includes(r.tool);
    add(tool, r.tool, t);
    if (toolOk) add(model, r.model, t);
    if (toolOk && (!s.models.length || s.models.includes(r.model))) add(project, r.project ?? UNATTRIBUTED, t);
  }
  for (const k of s.tools) if (!tool.has(k)) tool.set(k, 0);
  for (const k of s.models) if (!model.has(k)) model.set(k, 0);
  for (const k of s.projects) if (!project.has(k)) project.set(k, 0);
  const list = (m: Map<string, number>) => [...m.entries()].sort((a, b) => b[1] - a[1]).map(([key, value]) => ({ key, value }));
  return { tools: list(tool), models: list(model), projects: list(project) };
}

/** One value per bucket, every series together: the trend line under a big number. Null where nothing is priced. */
export function spark(recs: UsageRecord[], P: Period, m: ElementMeasure, price: Price): (number | null)[] {
  const cells = cellsOf(P.buckets.length), starts = startsOf(P);
  for (const r of recs) addTo(cells[indexAt(starts, r.ts)], valueOf(r, m, price));
  return cells.map(cellValue);
}

/** A model's first record in the selection's whole history, when it falls inside the period; `bucket` is its index there. */
export interface DuelMark { model: string; tool: ToolId; t: number; bucket: number }
/** The latest first record among the tools holding at least 10% of the range's tokens, and that tool. */
export interface DuelSince { t: number; tool: ToolId }
/**
 * `cells` holds each line's buckets, with `lead` buckets before the period's first so a 7-day average has a full week
 * from day one. `from` is the bucket each line's history begins in, and `cut` the first bucket of the day `since` falls in.
 */
export interface Duel { P: Period; hourly: boolean; keys: string[]; cells: Cell[][]; t: number[]; lead: number; from: number[]; cut: number; since: DuelSince | null; marks: DuelMark[]; unpriced: string[] }

/**
 * Every line with usage in the range, largest first: every tool, or the `limit` largest models or projects with the
 * rest folded into OTHER. Null with fewer than two named lines. A line has no value before its own first record: missing
 * history is not zero use.
 * `since` is set when it falls after the first bucket's day: before it, a tool with a tenth of the range's tokens has no
 * records (a tool's cleanup can delete its old files), so no line's share there is fair, whatever the grouping.
 * Marks are the days a model first appears, but not on its tool's first day, where only the tool's history starts,
 * nor a model under 5% of its tool's tokens in the range.
 */
export function duel(all: UsageRecord[], s: Scope, range: DashRange, now: number, g: GroupDim, m: ElementMeasure, price: Price, limit: number): Duel | null {
  const hourly = duelHourly(range), lead = hourly ? 0 : 7;
  const P = period(range, hourly ? "hour" : "day", now);
  const t = [...Array.from({ length: lead }, (_, i) => addDays(floorDay(P.start), i - lead)), ...startsOf(P)];

  interface Line { begun: number; tokens: number; cells: Cell[] }
  const lines = new Map<string, Line>();
  const tools = new Map<ToolId, { begun: number; tokens: number }>(), models = new Map<string, { t: number; tool: ToolId; tokens: number }>();
  for (const r of all) {
    if (!inScope(r, s)) continue;
    const k = keyOf(r, g);
    let l = lines.get(k), tool = tools.get(r.tool), model = models.get(r.model);
    if (!l) lines.set(k, (l = { begun: r.ts, tokens: 0, cells: cellsOf(t.length) }));
    if (!tool) tools.set(r.tool, (tool = { begun: r.ts, tokens: 0 }));
    if (!model) models.set(r.model, (model = { t: r.ts, tool: r.tool, tokens: 0 }));
    l.begun = Math.min(l.begun, r.ts); tool.begun = Math.min(tool.begun, r.ts);
    if (r.ts < model.t) { model.t = r.ts; model.tool = r.tool; }
    if (r.ts < t[0] || r.ts >= P.end) continue;
    addTo(l.cells[indexAt(t, r.ts)], valueOf(r, m, price));
    if (r.ts < P.start) continue;
    const n = totalOf(r);
    l.tokens += n; tool.tokens += n; model.tokens += n;
  }

  const inRange = (l: Line) => fold(l.cells.slice(lead));
  const order = new Map([...lines.values()].map((l) => [l, cellValue(inRange(l)) ?? -1]));
  const used = [...lines].filter(([, l]) => l.tokens > 0).sort((a, b) => order.get(b[1])! - order.get(a[1])! || (a[0] < b[0] ? -1 : 1));
  if (used.filter(([k]) => k !== UNATTRIBUTED).length < 2) return null;
  const shown = used.slice(0, limit), rest = used.slice(limit).map(([, l]) => l);
  if (rest.length) shown.push([OTHER, { begun: Math.min(...rest.map((l) => l.begun)), tokens: 0, cells: t.map((_, i) => fold(rest.map((l) => l.cells[i]))) }]);

  const total = [...tools.values()].reduce((a, x) => a + x.tokens, 0);
  let since: DuelSince | null = null;
  for (const [tool, x] of tools) if (x.tokens > 0 && x.tokens >= 0.1 * total && x.begun > (since?.t ?? -Infinity)) since = { t: x.begun, tool };
  if (since && since.t < addDays(floorDay(P.start), -6)) since = null;
  return {
    P, hourly, lead, t, since, keys: shown.map(([k]) => k), cells: shown.map(([, l]) => l.cells), from: shown.map(([, l]) => indexAt(t, l.begun)),
    cut: since ? indexAt(t, floorDay(since.t)) : 0,
    marks: [...models].filter(([model, x]) => { const own = tools.get(x.tool)!; return x.t >= P.start && x.t < P.end && model !== "unknown" && !model.startsWith("<") && floorDay(x.t) !== floorDay(own.begun) && x.tokens > 0 && x.tokens >= 0.05 * own.tokens; })
      .map(([model, x]) => ({ model, tool: x.tool, t: x.t, bucket: indexAt(t, x.t) - lead })).sort((a, b) => a.t - b.t),
    unpriced: shown.filter(([, l]) => !inRange(l).known).map(([k]) => k),
  };
}

/**
 * Per line per bucket: the share, and the sum it is a share of, over the window that ends with the bucket and starts
 * at `start` (the bucket itself, unless averaged). Before `since` a bucket has no share and its value is what that
 * bucket recorded. Null value: no history yet, or only unpriced responses.
 */
export interface DuelView { share: (number | null)[][]; value: (number | null)[][]; start: number[]; averaged: boolean }
/**
 * Each shown line's share of the shown lines' sum, per bucket; for cost, of the priced part. There is no share before
 * `since` or before the line's history begins, where it has only unpriced responses, or where nothing was recorded.
 * A line with nothing priced in the range has no daily share, but a 7-day average reaching before the range that holds
 * its priced cost counts it.
 * Averaged (day ranges only), each day's share divides the line's sum over the 7 days ending with it by every shown
 * line's total over those days from `since`, so the shares add up to 100% even when a line's history starts inside
 * them.
 */
export function duelView(d: Duel, hidden: ReadonlySet<string> = new Set(), avg: DuelAvg = "day"): DuelView {
  const averaged = avg === "week" && !d.hourly;
  const all = d.t.map((_, b) => d.cells.reduce((a, row, i) => a + (hidden.has(d.keys[i]) ? 0 : row[b].sum), 0));
  const first = (b: number) => (b < d.cut ? b : Math.max(averaged ? b - 6 : b, d.cut));
  const at = d.keys.map((k, i) => d.t.map((_, b) => {
    const c = fold(d.cells[i].slice(Math.max(first(b), d.from[i]), b + 1)), sum = b < d.from[i] ? null : cellValue(c);
    const of = all.slice(first(b), b + 1).reduce((a, v) => a + v, 0);
    return { sum, share: b < d.cut || hidden.has(k) || sum == null || !of || (!c.known && d.unpriced.includes(k)) ? null : sum / of };
  }).slice(d.lead));
  return { share: at.map((row) => row.map((c) => c.share)), value: at.map((row) => row.map((c) => c.sum)), averaged, start: d.t.map((_, b) => d.t[first(b)]).slice(d.lead) };
}

export interface Burn { spent: number; perDay: number | null; projected: number | null; dayOfMonth: number; daysInMonth: number; unpriced: number; daily: number[]; dailyUnpriced: number[] }
/**
 * Estimated cost this calendar month so far, the average per day over the last 7 days (or the days so far
 * when fewer), and where the month lands at that pace. A day with nothing priced but unpriced responses is
 * left out of the pace rather than counted as $0; with unpriced responses and nothing priced in those days there
 * is no pace and no projection. An estimate of API-equivalent cost, not a bill.
 */
export function burn(recs: UsageRecord[], s: Scope, now: number, price: Price): Burn {
  const start = floorMonth(now), daysInMonth = Math.round((floorMonth(addDays(start, 31)) - start) / D);
  const dayOfMonth = new Date(now).getDate();
  const days = cellsOf(daysInMonth);
  for (const r of recs) {
    if (r.ts < start || r.ts > now || !inScope(r, s)) continue;
    addTo(days[new Date(r.ts).getDate() - 1], costOf(r, price(r.model)));
  }
  const recent = days.slice(dayOfMonth - Math.min(7, dayOfMonth), dayOfMonth), paced = recent.filter((c) => cellValue(c) != null);
  const perDay = !recent.some((c) => c.known) && recent.some((c) => c.unknown) ? null : paced.reduce((a, c) => a + c.sum, 0) / paced.length;
  const spent = days.reduce((a, c) => a + c.sum, 0);
  return {
    spent, perDay, projected: perDay == null ? null : spent + perDay * (daysInMonth - dayOfMonth), dayOfMonth, daysInMonth,
    unpriced: days.reduce((a, c) => a + c.unknown, 0), daily: days.map((c) => c.sum), dailyUnpriced: days.map((c) => c.unknown),
  };
}

export interface UpDown { P: Period; keys: string[]; up: number[][]; down: number[][] }
/** Read (uncached input and cache reads) above the line, written (output and cache writes) below. Sums to the total. */
export function readWritten(recs: UsageRecord[], P: Period, g: GroupDim, price: Price, limit: number): UpDown {
  const { keys } = rank(recs, g, "total", price, limit);
  const idx = new Map(keys.map((k, i) => [k, i]));
  const starts = startsOf(P), up = keys.map(() => P.buckets.map(() => 0)), down = keys.map(() => P.buckets.map(() => 0));
  for (const r of recs) {
    const i = idx.get(keyOf(r, g)) ?? idx.get(OTHER);
    if (i == null) continue;
    const b = indexAt(starts, r.ts);
    up[i][b] += r.input + (r.cacheRead ?? 0);
    down[i][b] += r.output + (r.cacheWrite ?? 0);
  }
  return { P, keys, up, down };
}

/**
 * A part's value is null when none of its responses is priced; `unpriced` counts the responses it leaves out.
 * The OTHER part says how many keys it folds together in `members`.
 */
export interface Part { key: string; value: number | null; unpriced: number; members?: number }
export function parts(recs: UsageRecord[], g: GroupDim, m: ElementMeasure, price: Price, limit: number): Part[] {
  const r = rank(recs, g, m, price, limit);
  const shown = new Set(r.keys);
  let members = 0;
  for (const [k, c] of r.cells) if (!shown.has(k) && cellValue(c) !== 0) members++;
  return r.keys.map((key) => { const c = r.cells.get(key)!; return { key, value: cellValue(c), unpriced: c.unknown, ...(key === OTHER ? { members } : {}) }; }).filter((p) => p.value !== 0);
}

/** The first `rows` lines of a ranking, the last of them folding the rest into OTHER; nothing is lost. */
export function foldParts(all: Part[], rows: number): Part[] {
  if (all.length <= rows) return all;
  const kept = all.slice(0, Math.max(0, rows - 1)), rest = all.slice(kept.length), sum = fold(rest.map((p) => ({ sum: p.value ?? 0, known: p.value == null ? 0 : 1, unknown: p.unpriced })));
  return [...kept, { key: OTHER, value: cellValue(sum), unpriced: sum.unknown, members: rest.reduce((a, p) => a + (p.members ?? 1), 0) }];
}

/** Estimated cost and tokens of each token type over the priced responses, the cheapest per token last. */
export interface CostMix { parts: { type: TokenType; cost: number; tokens: number }[]; cost: number; tokens: number; unpriced: number }
export function costMix(recs: UsageRecord[], price: Price): CostMix {
  const cost = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }, tokens = { ...cost };
  let unpriced = 0;
  for (const r of recs) {
    const c = costParts(r, price(r.model));
    if (!c) { unpriced++; continue; }
    const n = { input: r.input, cacheRead: r.cacheRead ?? 0, cacheWrite: r.cacheWrite ?? 0, output: r.output };
    for (const t of ["input", "cacheRead", "cacheWrite", "output"] as const) { cost[t] += c[t]; tokens[t] += n[t]; }
  }
  const parts = (["input", "cacheRead", "cacheWrite", "output"] as const).map((type) => ({ type, cost: cost[type], tokens: tokens[type] })).sort((a, b) => b.cost - a.cost);
  return { parts, cost: parts.reduce((s, p) => s + p.cost, 0), tokens: parts.reduce((s, p) => s + p.tokens, 0), unpriced };
}

/** Unpriced responses by model, most first: what a cost chart leaves out. */
export function unpricedModels(recs: UsageRecord[], price: Price): { model: string; responses: number }[] {
  const by = new Map<string, number>();
  for (const r of recs) if (costOf(r, price(r.model)) == null) by.set(r.model, (by.get(r.model) ?? 0) + 1);
  return [...by.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([model, responses]) => ({ model, responses }));
}

export const LIVE_MS = 5 * 60e3;
export interface Beat { model: string; tool: ToolId; last: number; live: boolean; minutes: number[]; recent: number }
/**
 * Models with a response recorded in the last 60 minutes, newest first. Live means a response in the last
 * 5 minutes. `recs` is in time order, so only the last hour is read. Built from history files, so it is as fresh as the latest history read.
 */
export function heartbeat(recs: UsageRecord[], now: number): Beat[] {
  const by = new Map<string, Beat>();
  for (let i = recs.length - 1; i >= 0; i--) {
    const r = recs[i], age = now - r.ts;
    if (age >= 3600e3) break;
    if (age < 0) continue;
    const b = by.get(r.model) ?? { model: r.model, tool: r.tool, last: 0, live: false, minutes: new Array<number>(60).fill(0), recent: 0 };
    b.minutes[59 - Math.floor(age / 60e3)] += totalOf(r);
    b.last = Math.max(b.last, r.ts);
    if (age < LIVE_MS) b.recent++;
    by.set(r.model, b);
  }
  return [...by.values()].map((b) => ({ ...b, live: now - b.last < LIVE_MS })).sort((a, b) => b.last - a.last);
}
