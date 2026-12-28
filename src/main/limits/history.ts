// Limit readings kept on this computer, one point per window each time its use or reset changes, so the page can
// say how fast a limit is being used. Kept for 40 days, which covers a monthly window.
import type { LimitReading, LimitSourceId, ToolLimitStatus } from "@shared/types";
import { isPacePoint, paceOf, type PacePoint } from "@shared/limit-pace";
import type { JsonStore } from "../store";

const FILE = "limit-history.json";
const KEEP_MS = 40 * 864e5;
const PRUNE_BATCH_MS = 864e5;
type Points = Record<string, PacePoint[]>;
const RESET_JITTER_MS = 60e3;
const repeats = (p: PacePoint, used: number, resetsAt: number | null) =>
  p.used === used && (p.resetsAt === null || resetsAt === null ? p.resetsAt === resetsAt : Math.abs(p.resetsAt - resetsAt) <= RESET_JITTER_MS);

const valid = (v: unknown): v is Points => !!v && typeof v === "object" && !Array.isArray(v) && Object.values(v).every((l) => Array.isArray(l) && l.every(isPacePoint));

/** One account's window in one source: a folder that changes account starts a new line rather than continuing another's. */
const keyOf = (source: LimitSourceId, g: LimitReading, windowId: string) => `${source}/${g.account ?? ""}/${windowId}`;
/** The time a reading describes: the tool's own, when it reports one (Muse keeps an older reading), else when it was read. */
const timeOf = (g: LimitReading) => (g.freshness?.kind === "reported" ? g.freshness.asOf : g.observedAt);

export class LimitHistory {
  private points: Points;

  constructor(private readonly store: JsonStore, now = Date.now()) {
    this.points = store.read<Points>(FILE, {}, valid);
    let removed = false;
    for (const [k, list] of Object.entries(this.points)) {
      const kept: PacePoint[] = [];
      for (const p of list) if (now - p.at <= KEEP_MS && (!kept.length || !repeats(kept[kept.length - 1], p.used, p.resetsAt))) kept.push(p);
      if (kept.length !== list.length) { this.points[k] = kept; removed = true; }
    }
    if (removed) this.store.write(FILE, this.points).catch(() => {});
  }

  /** Add each window's latest good reading when it differs from the last point kept. */
  record(limits: Record<LimitSourceId, ToolLimitStatus>, now = Date.now()): void {
    let changed = false;
    for (const st of Object.values(limits)) {
      const g = st.lastGood;
      if (g?.state.kind !== "rows" || timeOf(g) > now || now - timeOf(g) > KEEP_MS) continue;
      for (const w of g.state.windows) {
        if (w.usedPercent == null) continue;
        const list = (this.points[keyOf(st.source, g, w.id)] ??= []);
        // After a clock correction, future points would block every new reading until the clock caught up.
        while (list.length && list[list.length - 1].at > now) { list.pop(); changed = true; }
        const last = list[list.length - 1];
        if (last && (last.at >= timeOf(g) || (now - last.at <= KEEP_MS && repeats(last, w.usedPercent, w.resetsAt)))) continue;
        list.push({ at: timeOf(g), used: w.usedPercent, resetsAt: w.resetsAt });
        changed = true;
      }
    }
    for (const [k, list] of Object.entries(this.points)) {
      if (list.length && now - list[0].at <= KEEP_MS + PRUNE_BATCH_MS) continue;
      const kept = list.filter((p) => now - p.at <= KEEP_MS);
      changed = true;
      if (kept.length) this.points[k] = kept; else delete this.points[k];
    }
    if (changed) this.store.write(FILE, this.points).catch(() => { /* points stay in memory */ });
  }

  /** The limits with each window's pace, for the page. */
  withPace(limits: Record<LimitSourceId, ToolLimitStatus>, now = Date.now()): Record<LimitSourceId, ToolLimitStatus> {
    const out = { ...limits };
    for (const [source, st] of Object.entries(limits) as [LimitSourceId, ToolLimitStatus][]) {
      const g = st.lastGood;
      if (g?.state.kind !== "rows") continue;
      const windows = g.state.windows.map((w) => {
        const pace = paceOf((this.points[keyOf(source, g, w.id)] ?? []).filter((p) => now - p.at <= KEEP_MS), w, timeOf(g));
        return pace ? { ...w, pace } : w;
      });
      out[source] = { ...st, lastGood: { ...g, state: { ...g.state, windows } } };
    }
    return out;
  }
}
