// Keeps normalized history current: starts from the saved history, reads changed files in the background.
import { existsSync, watch, type FSWatcher } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { TOOLS } from "@shared/tool-table";
import { folderKey, type DataFolder, type HistoryChange, type HistoryStatus, type RecordChange, type ToolId } from "@shared/types";
import { type HistoryDb, noEarliest } from "./db";
import { DB_FILE, DB_PER_FILE } from "./sqlite";
import { readHealth } from "./health";
import { listFiles, longPath, scan, skippedLines, statPath, type Source } from "./scan";

/** Reads are saved together, so a busy session writes each page of the store once a minute at most. */
const SAVE_GAP_MS = 60e3;
/** How often a first read shows what it has read so far. */
const PUSH_GAP_MS = 1500;
/** Live reads after a watched file grows: at most one per this gap, so a busy session costs little. */
const LIVE_GAP_MS = 2000;
/** The same gap while the person works in another window: every read redraws the charts of the open board. */
const AWAY_GAP_MS = 10_000;
/** The walk of every allowed folder: about 24,000 folder reads and stats on a long history, so it runs rarely. */
export const WALK_MS = 30 * 60e3;
/** After dropped events the walk comes this soon. This app's own walk drops events on a long history, so an immediate one would repeat itself. */
export const DROPPED_WALK_MS = 10 * 60e3;
/** Between walks a poll stats only the files written this recently. */
const RECENT_MS = 7 * 86_400e3;


/** History sources for the folders the person allowed. */
export function sourcesFor(folders: DataFolder[]): Source[] {
  return folders.filter((f) => f.enabled).map((f) => ({ tool: f.kind as ToolId, dir: f.path, match: (n) => TOOLS[f.kind].file.test(n), db: DB_FILE[f.kind as ToolId] }));
}

const NO_CHANGE: HistoryChange = { added: 0, changed: 0, removed: 0 };

export class HistoryService {
  status: HistoryStatus = { scanning: false, filesTotal: 0, filesDone: 0, earliest: noEarliest(), complete: false, lastScanAt: null, skippedLines: 0, errors: [], perFolder: {}, health: {} };
  private running: Promise<void> | null = null;
  // Gaps are timed on the monotonic clock: the wall clock can be set back.
  private lastSave = -Infinity;
  /** Keys sent since the last save, and whether the page still shows them. */
  private sent = new Map<string, boolean>();
  private closed = false;
  /** The one follow-up read queued behind a running read; every request made meanwhile waits for it. */
  private queued: Promise<void> | null = null;
  /** What the most recent finished read changed, response by response, and the files it couldn't read. */
  lastRead: { change: HistoryChange; errors: string[]; saveError?: string } = { change: NO_CHANGE, errors: [] };

  constructor(private readonly db: HistoryDb,
    /** null before folders are chosen, or when the choice could not be read: nothing is read, and nothing kept is dropped. */
    private readonly sources: () => Source[] | null,
    private readonly onChange: (change: RecordChange | null, status: HistoryStatus) => void,
    private readonly inUse: () => boolean = () => true) {
    this.status = { ...this.status, earliest: { ...db.earliest }, skippedLines: skippedLines(db), health: readHealth(db) };
  }

  /** Distinct responses read. */
  get count(): number { return this.db.count; }
  /** The whole history by response identity, built for a page that starts. */
  merged() { return this.db.merged(); }
  projects(): string[] { return this.db.projects(); }

  /**
   * Rescan. A request during a scan runs once more afterwards rather than in parallel, and resolves
   * only when that later read has finished, so its caller sees files changed after the earlier read began.
   */
  rescan(quick = false): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (!quick) this.wantFull = true;
    if (this.running) return (this.queued ??= this.running.then(() => { this.queued = null; return this.rescan(true); }));
    // A live read covers only the files seen growing; any full request made meanwhile wins.
    const paths = this.wantFull ? undefined : [...this.pending].map(([path, tool]) => ({ path, tool }));
    if (!paths) this.lastWalk = performance.now();
    this.wantFull = false;
    this.pending.clear();
    this.running = this.scanOnce(paths).catch((e: unknown) => {
      if (this.closed) return;
      const error = e instanceof Error ? e.message : String(e);
      // The store could not be read or written: go back to what it last saved, and read the rest again later.
      this.status = { ...this.status, scanning: false, errors: [error] };
      this.lastRead = { change: NO_CHANGE, errors: [error] };
      this.revert();
    }).finally(() => { this.running = null; });
    return this.running;
  }

  /** Watch, then read: a file made while the first read runs is caught by the watcher. */
  start(): Promise<void> {
    this.watch();
    return this.rescan();
  }

  /** The folders changed: the next read is a first read again, so it shows records as they arrive. */
  restart(): Promise<void> {
    this.restarted = true;
    this.status = { ...this.status, complete: false };
    return this.start();
  }

  private watchers: FSWatcher[] = [];
  /** Allowed folders with no watcher (missing, or not watchable here): every poll lists them. */
  private unwatched = new Set<Source>();
  private lastWalk = -Infinity;
  /** A live read brought responses since the folders were counted: a count takes 0.1 s on a long history, so a poll does it. */
  private recountFolders = false;
  private pending = new Map<string, ToolId>();
  private wantFull = false;
  /** restart() was called during the running read, so that read does not end the first read. */
  private restarted = false;
  private liveTimer: ReturnType<typeof setTimeout> | null = null;
  private lastLive = -Infinity;

  /**
   * Catch up on recent files without walking the folders. On Windows a watcher hears nothing while a tool keeps its
   * file open between writes, but a stat sees the new size (measured).
   */
  async poll(): Promise<void> {
    const now = Date.now();
    if (!this.status.complete) return this.running ?? this.rescan(); // the window takes focus during the first read
    if (performance.now() - this.lastWalk >= WALK_MS) return this.rescan();
    const recent = Object.entries(this.db.files).filter(([, e]) => !e.gone && now - e.mtimeMs < RECENT_MS);
    await Promise.all(recent.map(([path, e]) => this.look(path, e.tool)));
    for (const src of this.unwatched) {
      const files = await listFiles(src);
      for (const f of files) this.seen(f.path, src.tool, f);
      if (files.length) this.watchOne(src);
    }
    if (this.pending.size) {
      this.cancelLive(); // read now; a wait set while the window was not in use would hold back the next live read
      await this.rescan(true);
    }
    if (this.closed) return;
    this.status = { ...this.status, lastScanAt: now, ...(this.recountFolders ? { perFolder: this.perFolder() } : {}) };
    this.onChange(null, this.status);
  }

  /** Note a file for the next live read when its size or time moved. */
  private seen(path: string, tool: ToolId, st: Awaited<ReturnType<typeof statPath>>): boolean {
    const old = this.db.files[path], moved = !old || old.size !== st.size || old.mtimeMs !== st.mtimeMs || old.ctimeMs !== st.ctimeMs || old.ino !== st.ino;
    if (moved) this.pending.set(path, tool);
    return moved;
  }
  private look = (path: string, tool: ToolId) => statPath(path, tool).then((st) => this.seen(path, tool, st), () => false);

  /**
   * Watch the allowed folders and read a file within about a second of a tool writing to it.
   * Events are checked against the file's size and time first: Windows also reports reads (last-access
   * updates), including this app's own. The regular walk stays the source of truth.
   */
  watch(): void {
    this.unwatch();
    for (const src of this.sources() ?? []) this.watchOne(src);
  }

  private watchOne(src: Source): void {
    // Linux watches a missing folder without an error and never reports the one made later.
    if (!existsSync(src.dir)) { this.unwatched.add(src); return; }
    try {
      // Under an 8.3 short path Node 24.18 aborts at libuv's fs-event.c:72, and later versions can report short file names.
      const w = watch(longPath(src.dir), { recursive: true }, (_e, name) => {
        // No name: the system dropped events, so which files changed is unknown.
        if (!name) { this.lastWalk = Math.min(this.lastWalk, performance.now() - WALK_MS + DROPPED_WALK_MS); return; }
        // A conversation database's log changing means that database changed.
        const file = DB_PER_FILE.has(src.tool) ? String(name).replace(/\.db-wal$/, ".db") : String(name);
        if (!src.match(basename(file))) return;
        // A database's log changing means the database changed; files deeper in its folder are not it.
        if (src.db && file !== src.db && file !== `${src.db}-wal`) return;
        void this.look(join(src.dir, src.db ?? file), src.tool).then((moved) => { if (moved) this.liveSoon(); });
      });
      w.on("error", () => { w.close(); if (this.watchers.includes(w)) this.unwatched.add(src); }); // a folder removed while watched
      this.watchers.push(w);
      this.unwatched.delete(src);
    } catch { this.unwatched.add(src); }
  }

  unwatch(): void {
    for (const w of this.watchers.splice(0)) w.close();
    this.unwatched.clear();
    this.cancelLive();
  }

  private cancelLive(): void {
    if (this.liveTimer) clearTimeout(this.liveTimer);
    this.liveTimer = null;
  }

  private liveSoon() {
    if (this.liveTimer) return;
    const gap = this.inUse() ? LIVE_GAP_MS : AWAY_GAP_MS;
    this.liveTimer = setTimeout(() => { this.liveTimer = null; this.lastLive = performance.now(); void this.rescan(true); }, Math.max(200, gap - (performance.now() - this.lastLive)));
  }

  private async scanOnce(paths?: { path: string; tool: ToolId }[]): Promise<void> {
    const first = !this.status.complete, change: HistoryChange = { ...NO_CHANGE };
    this.restarted = false;
    this.status = { ...this.status, scanning: true };
    this.onChange(null, this.status);
    let pushed = performance.now();
    const push = () => {
      const c = this.db.change();
      for (const [k] of c.added) this.sent.set(k, true);
      for (const [k] of c.changed) this.sent.set(k, true);
      for (const k of c.removed) this.sent.set(k, false);
      change.added += c.added.length; change.changed += c.changed.length; change.removed += c.removed.length;
      this.status = { ...this.status, earliest: { ...this.db.earliest } };
      return c.added.length + c.changed.length + c.removed.length ? c : null;
    };
    if (first) this.db.bulk(true);
    const sources = this.sources();
    const res = await scan(sources ?? [], this.db, (p) => {
      if (!paths) this.status = { ...this.status, filesTotal: p.filesTotal, filesDone: p.filesDone }; // a live read keeps the full count
      const due = first && performance.now() - pushed > PUSH_GAP_MS;
      if (due) pushed = performance.now();
      this.onChange(due ? push() : null, this.status);
    }, { quick: !!paths, paths, keep: !sources });
    const rest = push();
    this.recountFolders ||= !!paths && !!rest;
    this.lastRead = { change, errors: res.errors.slice(0, 5) };
    this.status = {
      ...this.status, scanning: false, complete: !this.restarted, lastScanAt: Date.now(),
      skippedLines: skippedLines(this.db), errors: res.errors.slice(0, 5), health: readHealth(this.db),
      ...(paths ? {} : { perFolder: this.perFolder() }),
    };
    this.onChange(rest, this.status);
    if (first || performance.now() - this.lastSave >= SAVE_GAP_MS) this.flush();
    if (first) this.db.bulk(false);
  }

  /** Distinct responses in each allowed folder, by `folderKey`, so a folder that adds nothing shows as such. */
  private perFolder(): Record<string, number> {
    this.recountFolders = false;
    const sources = this.sources() ?? [], files = Object.entries(this.db.files);
    const counts = this.db.distinct(sources.map((s) => {
      // The reader joins paths with this system's separator, so compare against the folder spelled the same way.
      const dir = resolve(s.dir), under = dir.endsWith(sep) ? dir : dir + sep;
      return new Set(files.filter(([p, e]) => e.tool === s.tool && p.startsWith(under)).map(([p]) => p));
    }));
    return Object.fromEntries(sources.map((s, i) => [folderKey({ kind: s.tool, path: s.dir }), counts[i]]));
  }

  private revert(): void {
    this.lastWalk = -Infinity;
    let correction: RecordChange | null = null;
    try {
      correction = this.db.revert(this.sent);
      this.sent.clear();
      this.status = { ...this.status, earliest: { ...this.db.earliest }, skippedLines: skippedLines(this.db), health: readHealth(this.db), perFolder: this.perFolder() };
    } catch { /* the next start sets a damaged store aside */ }
    this.onChange(correction, this.status);
  }

  /** Save what was read since the last save. */
  flush(): void {
    this.lastSave = performance.now();
    try {
      // Quitting can land between a batch of files and the next update that counts their replies.
      if (this.closed && this.status.scanning) this.db.change();
      this.db.save();
      this.sent.clear();
    }
    catch (e) {
      this.lastRead = { ...this.lastRead, saveError: e instanceof Error ? e.message : String(e) };
      if (!this.closed) this.revert();
    }
  }
  /** Save and let go of the store, when the app quits. */
  close(): void { this.closed = true; this.unwatch(); this.flush(); this.db.close(); }
}
