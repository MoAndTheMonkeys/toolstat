// Limit checks: one in flight per tool, automatic checks at the chosen interval, manual refresh sharing
// the same limiter, an outer timeout, and slower retries after failures.
import { EMPTY } from "@shared/limit-rows";
import { sourceTool, type LimitFreshness, type LimitReading, type LimitSourceId, type LimitState, type LimitToolId, type LimitWindow, type RefreshResult, type ToolId, type ToolLimitStatus } from "@shared/types";
import { PERCENT_PENDING } from "./grok";

/** Reads one tool. Must settle promptly once `signal` aborts (the adapters stop their child process). */
/** `freshness` defaults to unknown: a read that succeeded says nothing about the age of the data. */
/** `fields`: an unrecognised reply's field names, never its values, to tell what a new tool version changed. */
export type Reader = (source: LimitSourceId, signal: AbortSignal) => Promise<{ state: LimitState; version: string | null; freshness?: LimitFreshness; account?: string; defaultSignIn?: true; fields?: string[] }>;

export interface PollerOptions {
  read: Reader;
  tools: LimitSourceId[];
  intervalMin: () => number;
  now?: () => number;
  /** Shortest gap between two checks of one tool, manual or automatic. */
  minGapMs?: number;
  /** Hard limit on one check, above the adapters' own timeouts. */
  hardTimeoutMs?: number;
  /** `save` is false when only "checking" or the next check's time moved: no reading changed. */
  onChange: (status: Record<LimitSourceId, ToolLimitStatus>, save: boolean) => void;
  /** The saved readings shared with the app. A confirmed sign-out or account change invalidates the saved copy too. */
  initial?: Partial<Record<LimitSourceId, LimitReading | null>>;
}

/** What the person is doing with the window: a locked screen has nobody looking. */
export interface Desk { focused: boolean; locked: boolean }
/** One line's facts: when its last check started (null: never) and whether its tool recorded a response here since. */
export interface Line { source: LimitSourceId; last: LimitState | undefined; /** The windows last read, which outlive a failed check. */ windows: LimitWindow[]; failures: number; startedAt: number | null; used: boolean; /** A limit of its tool that will reset is at 80% or more. */ high: boolean }

export const BUSY_MIN = 15, IDLE_MIN = 60;
const HIGH_PERCENT = 80;

/**
 * When a line is next checked; null while it waits for the screen to unlock.
 * A hub account costs one web request and keeps the chosen interval; a check of an installed tool starts its CLI,
 * so it keeps that interval only while someone looks or a limit is close. Failures double the gap, up to an hour.
 */
export function dueAt(l: Line, { focused, locked }: Desk, intervalMin: number, minGapMs: number): number | null {
  const hub = l.source.startsWith("hub:");
  if (locked && !hub) return null;
  if (l.startedAt === null) return 0;
  // A service can still answer with the old window for a while after its reset.
  const lagging = l.windows.some((w) => w.resetsAt != null && w.resetsAt <= l.startedAt! && l.startedAt! - w.resetsAt < IDLE_MIN * 60e3);
  const soon = hub || (!EMPTY.has(l.last?.kind) && (focused || l.high || l.failures > 0 || lagging));
  const base = Math.max(intervalMin, soon ? 0 : l.used && !EMPTY.has(l.last?.kind) ? BUSY_MIN : IDLE_MIN);
  const gaps = [l.failures > 1 ? Math.min(base * 2 ** (l.failures - 1), Math.max(base, 60)) * 60e3 : base * 60e3];
  // The first use of a new window brings the percentage or reading its service did not have yet.
  if (l.used && (hasPendingPercent(l.last) || (l.last?.kind === "no-limits" && l.last.transient))) gaps.push(minGapMs);
  for (const w of l.windows) if (w.resetsAt != null && w.resetsAt > l.startedAt) gaps.push(w.resetsAt + 2_000 - l.startedAt);
  return l.startedAt + Math.min(...gaps);
}

const isFailure = (s: LimitState) => s.kind === "error";

const afterCallerReturns = (): Promise<void> => Promise.resolve();

export class Poller {
  private status: Record<LimitSourceId, ToolLimitStatus>;
  private sources: LimitSourceId[];
  private lastStart: Partial<Record<LimitSourceId, number>> = {};
  /** Sources whose tool recorded a response since their last check started. */
  private used = new Set<LimitSourceId>();
  private desk: Desk = { focused: false, locked: false };
  private loop: NodeJS.Timeout | null = null;
  /** Running checks: their cancel handle and completion. A tool stays "checking" until its read settles. */
  private inflight = new Map<LimitSourceId, { tool: LimitToolId; ac: AbortController; done: Promise<void> }>();
  private stopped = false;
  private readonly now: () => number;
  private readonly minGap: number;
  private readonly hardTimeout: number;

  constructor(private readonly o: PollerOptions) {
    this.now = o.now ?? Date.now;
    this.minGap = o.minGapMs ?? 60_000;
    this.hardTimeout = o.hardTimeoutMs ?? 90_000;
    this.sources = [...o.tools];
    this.status = Object.fromEntries(this.sources.map((s) => [s, this.fresh(s)])) as Record<LimitSourceId, ToolLimitStatus>;
  }

  private fresh(s: LimitSourceId): ToolLimitStatus {
    return { tool: sourceTool(s), source: s, lastGood: this.o.initial?.[s] ?? null, lastAttempt: null, checking: false, nextCheckAt: this.now(), consecutiveFailures: 0 };
  }

  /** Change what is read, such as another Claude Code folder: a new source is due at once, a removed one is cancelled. */
  setSources(next: LimitSourceId[]): void {
    for (const s of this.sources) if (!next.includes(s)) { this.inflight.get(s)?.ac.abort(); delete this.status[s]; }
    for (const s of next) this.status[s] ??= this.fresh(s);
    this.sources = [...next];
    this.plan();
    this.emit(true);
    this.tick();
  }

  snapshot(): Record<LimitSourceId, ToolLimitStatus> {
    return structuredClone(this.status);
  }

  private emit(save: boolean) {
    this.o.onChange(this.snapshot(), save);
  }

  /** Null when never checked; a start ahead of the clock means the clock was set back, so it counts for nothing. */
  private startedAt(source: LimitSourceId): number | null {
    const t = this.lastStart[source];
    return t === undefined || t > this.now() ? null : t;
  }

  private due(source: LimitSourceId): number | null {
    const st = this.status[source], now = this.now();
    const high = this.sources.some((s) => { const g = this.status[s].tool === st.tool && this.status[s].lastGood?.state; return g && g.kind === "rows" && g.windows.some((w) => w.usedPercent != null && w.usedPercent >= HIGH_PERCENT && w.resetsAt != null && w.resetsAt > now); });
    const good = st.lastGood?.state;
    return dueAt({ source, last: st.lastAttempt?.state, windows: good?.kind === "rows" && !EMPTY.has(st.lastAttempt?.state.kind) ? good.windows : [], failures: st.consecutiveFailures, startedAt: this.startedAt(source), used: this.used.has(source), high }, this.desk, this.o.intervalMin(), this.minGap);
  }

  /** Sets when each line is next checked; true when one moved. A line already due, such as one waiting behind another of its tool, stays due. */
  private plan(): boolean {
    let moved = false;
    for (const s of this.sources) {
      const st = this.status[s], next = this.due(s);
      if (st.checking || next === st.nextCheckAt || (next !== null && st.nextCheckAt !== null && st.nextCheckAt <= this.now())) continue;
      st.nextCheckAt = next;
      moved = true;
    }
    return moved;
  }

  /** One check of one tool. The hard timeout cancels the read; the result is recorded once it settles. */
  private async check(source: LimitSourceId, ac: AbortController): Promise<void> {
    const st = this.status[source];
    let timedOut = false;
    const failed = (detail: string): Awaited<ReturnType<Reader>> => ({ state: { kind: "error", detail }, version: null });
    // The read always settles (failures become an error state); the timer only cancels it, it never wins.
    const timer = setTimeout(() => { timedOut = true; ac.abort(); }, this.hardTimeout);
    let res: Awaited<ReturnType<Reader>>;
    try {
      await afterCallerReturns();
      res = await this.o.read(source, ac.signal);
    } catch (e) {
      res = failed(e instanceof Error ? e.message : String(e));
    } finally {
      clearTimeout(timer);
    }
    if (timedOut) res = failed("The check took too long and was stopped.");
    if (this.stopped || this.status[source] !== st) return;
    const reading: LimitReading = { tool: st.tool, state: res.state, observedAt: this.now(), freshness: res.freshness ?? { kind: "unknown" }, toolVersion: res.version, ...(res.account ? { account: res.account } : {}), ...(res.defaultSignIn ? { defaultSignIn: true as const } : {}), ...(res.state.kind === "unrecognised" ? { fields: res.fields ?? [] } : {}) };
    st.lastAttempt = reading;
    if (res.state.kind === "rows") st.lastGood = reading;
    else if (res.state.kind === "signed-out" || (res.state.kind === "no-limits" && !res.state.transient) || (res.account && res.account !== st.lastGood?.account)) {
      st.lastGood = null;
      if (this.o.initial) delete this.o.initial[source];
    }
    st.consecutiveFailures = isFailure(res.state) ? st.consecutiveFailures + 1 : 0;
    st.checking = false;
    st.nextCheckAt = this.due(source);
    this.plan();
    this.emit(true);
  }

  /** Start a check if allowed. Returns immediately; the result arrives through onChange. */
  start(source: LimitSourceId, manual: boolean): RefreshResult {
    const st = this.status[source];
    if (!st) return { started: false, reason: "No such limit source." };
    if (st.checking) return { started: false, reason: "A check is already running; this refresh shares it." };
    const since = this.now() - (this.startedAt(source) ?? -Infinity);
    // The limit spaces out calls to the tool; a "not found" check called nothing, so it doesn't count.
    if (since < this.minGap && st.lastAttempt?.state.kind !== "not-found") {
      return { started: false, reason: manual ? `Checked ${Math.round(since / 1000)}s ago.` : "too soon", retryInMs: this.minGap - since };
    }
    if (this.stopped) return { started: false, reason: "Toolstat is closing." };
    // One check per tool at a time: another Claude Code folder waits, due, and starts when this one ends.
    if ([...this.inflight.values()].some((r) => r.tool === st.tool)) {
      st.nextCheckAt = Math.min(st.nextCheckAt ?? Infinity, this.now());
      return { started: false, reason: "Another check of this tool is running; this one follows it." };
    }
    st.checking = true;
    this.lastStart[source] = this.now();
    this.used.delete(source);
    this.emit(false);
    const ac = new AbortController();
    const done = this.check(source, ac).finally(() => {
      if (this.inflight.get(source)?.ac === ac) this.inflight.delete(source);
      if (!this.stopped) this.tick();
    });
    this.inflight.set(source, { tool: st.tool, ac, done });
    return { started: true };
  }

  /** A tool recorded a response on this computer. */
  toolUsed(tool: ToolId): void {
    for (const s of this.sources) if (this.status[s].tool === tool) this.used.add(s);
    this.reschedule();
  }

  /** The window gained or lost focus, or the screen was locked or unlocked. */
  look(desk: Partial<Desk>): void {
    Object.assign(this.desk, desk);
    this.reschedule();
  }

  refresh(source?: LimitSourceId): Record<LimitSourceId, RefreshResult> {
    const out = {} as Record<LimitSourceId, RefreshResult>;
    for (const t of source ? [source] : this.sources) out[t] = this.start(t, true);
    return out;
  }

  /** Reads a source at once, however lately it was asked: the person has just signed in. */
  recheck(source: LimitSourceId): RefreshResult {
    delete this.lastStart[source];
    return this.start(source, true);
  }

  /** Start every check that is due. Called by the loop; safe to call any time. */
  tick(): void {
    for (const t of this.sources) {
      const st = this.status[t];
      if (!st.checking && st.nextCheckAt != null && this.now() >= st.nextCheckAt) this.start(t, false);
    }
  }

  /** Something that decides when lines are due changed: the interval, the window, a tool's use, or a wake from sleep. */
  reschedule(): void {
    if (this.plan()) this.emit(false);
    this.tick();
  }

  run(tickMs = 15_000): void {
    if (this.loop) return;
    this.tick();
    this.loop = setInterval(() => this.tick(), tickMs);
  }

  /** Stop scheduling, cancel running checks and wait (bounded) until their child processes are gone. */
  async stop(maxWaitMs = 5000): Promise<void> {
    this.stopped = true;
    if (this.loop) clearInterval(this.loop);
    this.loop = null;
    const running = [...this.inflight.values()];
    for (const r of running) r.ac.abort();
    let deadline: NodeJS.Timeout | undefined;
    await Promise.race([Promise.allSettled(running.map((r) => r.done)), new Promise((r) => { deadline = setTimeout(r, maxWaitMs); })]);
    clearTimeout(deadline);
  }
}

export const hasPendingPercent = (s: LimitState | undefined): boolean => s?.kind === "rows" && s.windows.some((w) => w.usedPercent == null && w.note === PERCENT_PENDING);
