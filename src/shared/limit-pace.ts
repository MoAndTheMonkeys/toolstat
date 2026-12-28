// How fast a limit window is being used, from the readings saved on this computer. No model calls, no guesses
// about the account: a straight line from the first reading since the window last reset to the latest one.
import type { LimitWindow } from "./types";

/** One saved reading of one window: when, how much was used, and when the window said it resets. */
export interface PacePoint { at: number; used: number; resetsAt: number | null }

export const isPacePoint = (p: unknown): p is PacePoint => {
  const x = p as PacePoint;
  return !!x && typeof x === "object" && Number.isFinite(x.at) && Number.isFinite(x.used) && (x.resetsAt === null || Number.isFinite(x.resetsAt));
};

export interface LimitPace {
  /** Percentage points of the window used per hour since `since`. */
  perHour: number;
  since: number;
  /** When the window reaches 100% at this pace; null when it lasts until its known reset, or there is no use. */
  fullAt: number | null;
  /** The window reports a reset, and `fullAt` comes before it. */
  beforeReset: boolean;
}

/** A reset moves resetsAt forward and drops the use; a few minutes of drift in the reported reset is the same window. */
const SAME_RESET_MS = 10 * 60e3;
/** Less than this much history says nothing about a pace. */
const MIN_SPAN_MS = 30 * 60e3;

/** The readings of the window's current period, oldest first: the trailing run since the last reset. */
export function currentPeriod(points: PacePoint[], w: Pick<LimitWindow, "resetsAt">): PacePoint[] {
  const out: PacePoint[] = [];
  for (let i = points.length - 1; i >= 0; i--) {
    const p = points[i], next = out[0];
    const sameReset = w.resetsAt == null || p.resetsAt == null ? p.resetsAt === w.resetsAt : Math.abs(p.resetsAt - w.resetsAt) <= SAME_RESET_MS;
    if (!sameReset || (next && p.used > next.used)) break;
    out.unshift(p);
  }
  return out;
}

/** `at` is the time the reading describes: the tool's own time when it reports one, else when Toolstat read it. */
export function paceOf(points: PacePoint[], w: Pick<LimitWindow, "usedPercent" | "resetsAt">, at: number): LimitPace | null {
  if (w.usedPercent == null) return null;
  const period = currentPeriod(points, w);
  const first = period[0];
  if (!first || at - first.at < MIN_SPAN_MS || w.usedPercent < first.used) return null;
  const perHour = ((w.usedPercent - first.used) / (at - first.at)) * 3600e3;
  if (perHour <= 0) return { perHour: 0, since: first.at, fullAt: null, beforeReset: false };
  const fullAt = at + ((100 - w.usedPercent) / perHour) * 3600e3;
  if (w.resetsAt != null && fullAt >= w.resetsAt) return { perHour, since: first.at, fullAt: null, beforeReset: false };
  return { perHour, since: first.at, fullAt, beforeReset: w.resetsAt != null };
}

/**
 * The row warns only for a window with a known reset and length, when the line runs out before the reset and
 * either the readings cover a tenth of the window (two daytime hours say little about a week with nights in it)
 * or it runs out within 12 hours.
 */
export function paceWarns(w: Pick<LimitWindow, "pace" | "windowMins">, at: number): boolean {
  const p = w.pace;
  if (!p?.beforeReset || p.fullAt == null || w.windowMins == null) return false;
  return at - p.since >= w.windowMins * 6e3 || p.fullAt - at <= 12 * 3600e3;
}
