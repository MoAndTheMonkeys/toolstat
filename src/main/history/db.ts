// The history store: every response as each file holds it, in one SQLite file. Main keeps only the file entries and the
// names in memory; the page is sent the whole history once, then what each read changed.
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { TOOL_IDS, type RecordChange, type ToolId, type UsageRecord } from "@shared/types";
import type { Log } from "../log";
import { alive } from "../store";
import { type KeyedRecord, preferCopy } from "./parse";
import { type FileEntry, museParent, normalizeProject, READER_VERSION, startFolder, startsOf } from "./scan";

const SCHEMA = `
create table if not exists meta(k text primary key, v text) without rowid;
create table if not exists name(id integer primary key, s text not null unique);
create table if not exists file(id integer primary key, path text not null unique, state text not null);
create table if not exists rec(file int, key text, n int, ts int, model int, project int, input int, cache_read int, cache_write int,
  cache_write_1h int, output int, flags int, turn int, primary key(file, key, n)) without rowid;`;
const INDEX = "create index if not exists rec_key on rec(key)";
const COLS = "file, key, n, ts, model, project, input, cache_read, cache_write, cache_write_1h, output, flags";
type Row = [file: number, key: string, n: number, ts: number, model: number, project: number | null, input: number, cacheRead: number | null, cacheWrite: number | null, cacheWrite1h: number, output: number, flags: number];
const UNSPLIT = 1, COPIED = 2, FALLBACK = 4;

/** Page cache of a first read, whose rows land all over the key index, and of everything after it, in KiB. */
const BULK_CACHE = 64_000, CACHE = 2_000;

const KEY_CHARS = "-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz"; // base64url
/** A response's stored identity: 96 bits of its key, a third of the key's length. */
export const keyId = (key: string) => createHash("sha1").update(key).digest("base64url").slice(0, 16);

const FIELDS = Object.keys({ ts: 1, tool: 1, model: 1, project: 1, input: 1, cacheRead: 1, cacheWrite: 1, cacheWrite1h: 1, output: 1, inputUnsplit: 1 } satisfies Record<keyof UsageRecord, 1>) as (keyof UsageRecord)[];
const sameRecord = (a: UsageRecord, b: UsageRecord) => FIELDS.every((f) => a[f] === b[f]);

/** A record as the page has it. */
const plain = ({ key: _key, turnId: _turn, copied: _copied, ...r }: KeyedRecord): UsageRecord => r;

/** Claude writes a response once per content block and Pi's forks copy theirs: the fullest copy counts. */
const byFullest = (tool: ToolId) => tool === "claude" || tool === "pi";

export const noEarliest = () => Object.fromEntries(TOOL_IDS.map((t) => [t, null])) as Record<ToolId, number | null>;
type SavedCache = { version: number; files: Record<string, FileEntry & { records: KeyedRecord[] }> };

/** An entry whose file, when it is still on disk, is read again from the start. */
const unread = (e: FileEntry): FileEntry => ({ ...e, size: -1, ino: -1, lines: undefined });

/** The store's own content is bad, as against a disk that is full or a file another program holds. */
class Damaged extends Error {}
const code = (e: unknown) => ((e as { errcode?: number }).errcode ?? 0) & 0xff;
const isDamage = (e: unknown) => e instanceof Damaged || e instanceof SyntaxError || [11, 26].includes(code(e)); // SQLITE_CORRUPT, SQLITE_NOTADB

export class HistoryDb {
  /** What each file holds besides its records, by path. */
  files: Record<string, FileEntry> = {};
  /** Distinct responses, and each tool's first, as of the last change(). */
  count = 0;
  earliest = noEarliest();
  private readonly sql: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();
  private ids = new Map<string, number>();
  private paths: string[] = [];
  private names: string[] = [];
  private nameIds = new Map<string, number>();
  private starts = startsOf({});
  private newStarts = false;
  /** Projects as shown, by recorded name: rolled up to a session's start folder for Claude Code and Codex, or only normalized. */
  private rolled = new Map<string, string | null>();
  /** Every response written since the last change(), as the page has it. */
  private was = new Map<string, UsageRecord | null>();
  private tracking = true;
  private unsaved = new Set<string>();
  private open = false;

  /** `kept`: the file must be a store already, so an empty or foreign one is damage and not a new history. */
  constructor(readonly path = ":memory:", kept = false) {
    this.sql = new DatabaseSync(path, { timeout: 5000 });
    try {
      this.sql.exec(`pragma journal_mode = wal; pragma synchronous = normal; pragma cache_size = -${CACHE}`);
      const check = this.sql.prepare("pragma quick_check(1)").get()!.quick_check;
      if (check !== "ok") throw new Damaged(String(check));
      if (kept && !this.sql.prepare("select 1 from sqlite_master where name = 'meta'").get()) throw new Damaged("no history in it");
      // After a downgrade, use the in-memory fallback before changing tables this reader may not understand.
      if (kept && Number(this.sql.prepare("select v from meta where k = 'reader'").get()?.v) > READER_VERSION) throw new Error("history saved by a newer Toolstat");
      this.sql.exec(SCHEMA + INDEX);
      this.load();
      if (kept && !this.all("select 1 from meta where k = 'reader'").length) throw new Damaged("never saved");
    } catch (e) { this.sql.close(); throw e; }
  }

  private q(sql: string): StatementSync {
    let s = this.statements.get(sql);
    if (!s) { this.statements.set(sql, (s = this.sql.prepare(sql))); s.setReturnArrays(true); }
    return s;
  }
  private all<T>(sql: string, ...args: (string | number | null)[]): T[] { return this.q(sql).all(...args) as unknown as T[]; }

  private load(): void {
    this.files = {}; this.ids.clear(); this.paths = []; this.names = []; this.nameIds.clear(); this.rolled.clear(); this.was.clear(); this.unsaved.clear();
    for (const [id, s] of this.all<[number, string]>("select id, s from name")) { this.names[id] = s; this.nameIds.set(s, id); }
    for (const [id, path, state] of this.all<[number, string, string]>("select id, path, state from file order by id")) { this.files[path] = JSON.parse(state); this.ids.set(path, id); this.paths[id] = path; }
    this.starts = startsOf(this.files);
    this.newStarts = false;
    const meta = Object.fromEntries(this.all<[string, string]>("select k, v from meta"));
    this.count = Number(meta.count ?? 0);
    this.earliest = { ...noEarliest(), ...JSON.parse(meta.earliest ?? "{}") };
    if (meta.reader !== undefined && Number(meta.reader) !== READER_VERSION) this.outdate();
  }

  /** Parsing rules changed: every file still on disk is read again from the start, and a deleted one keeps its usage as last read. */
  outdate(): void {
    for (const [path, e] of Object.entries(this.files)) if (!e.gone) this.set(path, unread(e));
  }

  private begin(): void { if (!this.open) { this.sql.exec("begin"); this.open = true; } }

  /** Save what changed since the last save. Until then a crash loses only reads that the files still hold. */
  save(): boolean {
    if (!this.open) return false;
    for (const path of this.unsaved) if (this.files[path]) this.q("update file set state = ? where id = ?").run(JSON.stringify(this.files[path]), this.ids.get(path)!);
    for (const [k, v] of [["reader", READER_VERSION], ["count", this.count], ["earliest", JSON.stringify(this.earliest)]]) this.q("insert or replace into meta values (?, ?)").run(k, String(v));
    this.sql.exec("commit");
    this.open = false;
    this.unsaved.clear();
    return true;
  }
  /** Go back to what was last saved, correcting the keys the page saw before the rollback. */
  revert(sent?: ReadonlyMap<string, boolean>): RecordChange {
    if (this.sql.isTransaction) this.sql.exec("rollback");
    this.open = false;
    this.load();
    const correction: RecordChange = { added: [], changed: [], removed: [] };
    if (sent) for (const [key, visible] of sent) {
      const saved = this.count ? this.record(key) : null;
      if (saved) (visible ? correction.changed : correction.added).push([key, saved]);
      else if (visible) correction.removed.push(key);
    }
    return correction;
  }
  close(): void { this.sql.close(); }
  /** Save a store being built, empty or not, all of it in its one file. */
  finish(): void {
    this.begin();
    this.save();
    this.sql.exec("pragma wal_checkpoint(truncate)");
  }

  /** Keep the key index in memory while a first read fills it. */
  bulk(on: boolean): void { this.sql.exec(`pragma cache_size = -${on ? BULK_CACHE : CACHE}${on ? "" : "; pragma shrink_memory"}`); }

  // ---------------------------------------------------------------- writing

  private name(s: string | null | undefined): number | null {
    if (s == null) return null;
    let id = this.nameIds.get(s);
    if (id === undefined) {
      id = Number(this.q("insert into name(s) values (?)").run(s).lastInsertRowid);
      this.names[id] = s;
      this.nameIds.set(s, id);
    }
    return id;
  }

  private touch(keys: Iterable<string>): void { if (this.tracking) for (const k of keys) if (!this.was.has(k)) this.was.set(k, this.record(k)); }
  private touchFile(path: string): void {
    const id = this.ids.get(path);
    if (this.tracking && id !== undefined) this.touch(this.all<[string]>("select distinct key from rec where file = ?", id).map(([k]) => k));
  }

  /** A Muse subagent without a workspace is shown under its parent session's. */
  private touchSubagents(path: string): void {
    const under = dirname(path);
    for (const p in this.files) if (p.startsWith(under) && this.files[p].muse?.workspace === null && museParent(p) === path) this.touchFile(p);
  }

  /** Replace a file's entry, its records as they are. */
  set(path: string, entry: FileEntry): void {
    this.begin();
    const old = this.files[path];
    if (old && !old.gone !== !entry.gone) this.touchFile(path);
    if (entry.muse && (old?.muse?.workspace ?? null) !== entry.muse.workspace) {
      this.touchFile(path);
      this.touchSubagents(path);
    }
    if (!old) {
      const id = Number(this.q("insert into file(path, state) values (?, '')").run(path).lastInsertRowid);
      this.ids.set(path, id);
      this.paths[id] = path;
    }
    if (!old || old.codex?.sessionCwd !== entry.codex?.sessionCwd) this.newStarts = true;
    this.files[path] = entry;
    this.unsaved.add(path);
  }

  /** Store what a read of a file found: `records` replace what it held, or join them after an append. */
  put(path: string, entry: FileEntry, records: KeyedRecord[], append = false): void {
    const old = this.files[path];
    if (!append) this.touchFile(path);
    this.set(path, entry);
    const id = this.ids.get(path)!;
    if (!append) this.q("delete from rec where file = ?").run(id);
    else if (old?.codex) this.retell(id, old, entry);
    const byKey = new Map<string, { copies: KeyedRecord[]; had: number; changed: boolean }>();
    for (let r of records) {
      if (entry.codex?.hasUsageRecords && isFallback(r)) continue;
      r = told(r, entry);
      const k = keyId(r.key);
      let b = byKey.get(k);
      if (!b) {
        const copies = append ? this.all<Row>(`select ${COLS} from rec where file = ? and key = ? order by n`, id, k).map((row) => this.stored(row)) : [];
        byKey.set(k, (b = { copies, had: copies.length, changed: false }));
      }
      if (addCopy(b.copies, r)) b.changed = true;
    }
    for (const [k, { copies, had, changed }] of byKey) {
      if (!changed) continue;
      this.touch([k]);
      if (had) this.q("delete from rec where file = ? and key = ?").run(id, k);
      copies.forEach((r, n) => this.q("insert into rec values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(id, k, n, r.ts, this.name(r.model), this.name(r.project), r.input, r.cacheRead, r.cacheWrite, r.cacheWrite1h, r.output,
        (r.inputUnsplit ? UNSPLIT : 0) | (r.copied ? COPIED : 0) | (isFallback(r) ? FALLBACK : 0), this.name(r.turnId)));
    }
  }

  /** Codex: a turn's own context can follow its records, and the first usage record ends the count of the fallback's. */
  private retell(id: number, old: FileEntry, entry: FileEntry): void {
    if (entry.codex!.hasUsageRecords && !old.codex!.hasUsageRecords) {
      this.touch(this.all<[string]>(`select key from rec where file = ? and flags & ${FALLBACK}`, id).map(([k]) => k));
      this.q(`delete from rec where file = ? and flags & ${FALLBACK}`).run(id);
    }
    for (const [t, now] of Object.entries(entry.codex!.turns)) {
      const before = old.codex!.turns[t], turn = this.nameIds.get(t);
      if (turn === undefined || (before && before.model === now.model && before.cwd === now.cwd)) continue;
      this.touch(this.all<[string]>("select key from rec where file = ? and turn = ?", id, turn).map(([k]) => k));
      this.q("update rec set model = coalesce(?, model), project = coalesce(?, project) where file = ? and turn = ?").run(this.name(now.model), this.name(now.cwd), id, turn);
    }
  }

  drop(path: string): void {
    this.begin();
    this.touchFile(path);
    if (this.files[path].muse) this.touchSubagents(path);
    const id = this.ids.get(path)!;
    this.q("delete from rec where file = ?").run(id);
    this.q("delete from file where id = ?").run(id);
    delete this.files[path];
    delete this.paths[id];
    this.ids.delete(path);
    this.newStarts = true;
  }

  // ---------------------------------------------------------------- reading

  private stored([, key, , ts, model, project, input, cacheRead, cacheWrite, cacheWrite1h, output, flags]: Row, tool: ToolId = "claude"): KeyedRecord {
    const r: KeyedRecord = { key, ts, tool, model: this.names[model], project: project == null ? null : this.names[project], input, cacheRead, cacheWrite, cacheWrite1h, output };
    if (flags & UNSPLIT) r.inputUnsplit = true;
    if (flags & COPIED) r.copied = true;
    return r;
  }

  /** A copy as it counts, with the project it is shown under. */
  private resolve(path: string, r: KeyedRecord): KeyedRecord {
    const e = this.files[path];
    r.tool = e.tool;
    if (r.project == null && e.muse && !e.muse.workspace) r.project = this.files[museParent(path)]?.muse?.workspace ?? null;
    if (r.project == null) return r;
    if (e.tool !== "claude" && e.tool !== "codex") r.project = normalizeProject(r.project);
    else {
      let p = this.rolled.get(r.project);
      if (p === undefined) this.rolled.set(r.project, (p = normalizeProject(startFolder(r.project, this.starts))));
      r.project = p;
    }
    return r;
  }

  /** The one record that counts among a response's copies, in file order: files on disk first, a deleted file's only when none holds it. */
  private pick(copies: { path: string; r: KeyedRecord }[]): UsageRecord | null {
    const current = copies.filter((c) => !this.files[c.path].gone);
    let best: KeyedRecord | null = null;
    for (const c of current.length ? current : copies) {
      const r = this.resolve(c.path, c.r);
      if (!best) best = r;
      else if (byFullest(r.tool)) best = preferCopy(best, r);
      // A Codex fork can stamp a replay with the fork's date and workspace.
      else if (r.tool === "codex" && r.ts < best.ts) best = r;
    }
    return best && plain(best);
  }

  private copy = (row: Row) => ({ path: this.paths[row[0]], r: this.stored(row) });
  private record(key: string): UsageRecord | null { return this.pick(this.all<Row>(`select ${COLS} from rec where key = ? order by file, n`, key).map(this.copy)); }

  /** The merged history by response identity, built from the store for a page that starts. */
  merged(): Map<string, UsageRecord> {
    if (this.newStarts) this.rollUp();
    const several = new Set(this.all<[string]>("select key from rec group by key having count(*) > 1").map(([k]) => k));
    const out = new Map<string, UsageRecord>();
    for (const row of this.q(`select ${COLS} from rec`).iterate() as unknown as Iterable<Row>) if (!several.has(row[1])) out.set(row[1], plain(this.resolve(this.paths[row[0]], this.stored(row))));
    for (const k of several) out.set(k, this.record(k)!);
    return out;
  }

  /** What the page must change since the last call, response by response. */
  change(): RecordChange {
    if (this.newStarts) this.rollUp();
    const change: RecordChange = { added: [], changed: [], removed: [] };
    let first = false;
    for (const [k, was] of this.was) {
      const now = this.record(k);
      if (now && !was) change.added.push([k, now]);
      else if (now && !sameRecord(was!, now)) change.changed.push([k, now]);
      else if (!now && was) change.removed.push(k);
      if (was && was.ts === this.earliest[was.tool] && now?.ts !== was.ts) first = true;
      if (now && !(this.earliest[now.tool]! <= now.ts && this.earliest[now.tool] != null)) this.earliest[now.tool] = now.ts;
    }
    this.was.clear();
    this.count += change.added.length - change.removed.length;
    if (first) this.recount();
    return change;
  }

  /** Count again from the records. */
  private recount(merged = this.merged()): void {
    this.count = merged.size;
    this.earliest = noEarliest();
    for (const r of merged.values()) if (this.earliest[r.tool] == null || r.ts < this.earliest[r.tool]!) this.earliest[r.tool] = r.ts;
  }

  /** A new or removed session folder can move the project of responses in files no read touched. */
  private rollUp(): void {
    const next = startsOf(this.files);
    const show = (p: string, s: typeof next) => normalizeProject(startFolder(p, s));
    const moved = this.all<[number]>("select distinct project from rec where project is not null").map(([id]) => id).filter((id) => show(this.names[id], this.starts) !== show(this.names[id], next));
    if (moved.length) this.touch(this.all<[string]>("select distinct key from rec where project in (select value from json_each(?))", JSON.stringify(moved)).map(([k]) => k));
    this.starts = next;
    this.newStarts = false;
    this.rolled.clear();
  }

  /** Every project the history shows. */
  projects(): string[] {
    if (this.newStarts) this.rollUp();
    return [...new Set(this.all<[number, number | null]>("select distinct file, project from rec").map(([file, project]) => this.resolve(this.paths[file], { project: project == null ? null : this.names[project] } as KeyedRecord).project).filter((p): p is string => !!p))];
  }

  /** Distinct responses in each group of files. */
  distinct(groups: Set<string>[]): number[] {
    const out = groups.map(() => 0);
    for (const [file, n] of this.all<[number, number]>("select file, count(*) from rec group by file")) groups.forEach((g, i) => { if (g.has(this.paths[file])) out[i] += n; });
    let last = "", held: boolean[] = [];
    for (const [key, file] of this.all<[string, number]>("select key, file from rec where key in (select key from rec group by key having count(*) > 1) order by key")) {
      if (key !== last) { last = key; held = groups.map(() => false); }
      groups.forEach((g, i) => { if (g.has(this.paths[file])) { if (held[i]) out[i]--; held[i] = true; } });
    }
    return out;
  }
  /** What one file holds, as stored. */
  recordsIn(path: string): KeyedRecord[] { return this.all<Row>(`select ${COLS} from rec where file = ? order by key, n`, this.ids.get(path) ?? -1).map((r) => this.stored(r, this.files[path].tool)); }

  // ---------------------------------------------------------------- the JSON cache of 0.5.93 and older

  /** Fill an empty store from the saved cache, then check that it gives the same history as the cache itself does. */
  import(saved: SavedCache): void {
    this.sql.exec("drop index rec_key");
    this.tracking = false; // no page has anything yet
    try { for (const [path, { records, ...entry }] of Object.entries(saved.files)) this.put(path, entry, records); }
    finally { this.tracking = true; this.sql.exec(INDEX); }
    this.starts = startsOf(this.files);
    this.newStarts = false;
    const merged = this.merged();
    const copies = new Map<string, { path: string; r: KeyedRecord }[]>();
    for (const [path, entry] of Object.entries(saved.files)) for (const r of entry.records) {
      if (entry.codex?.hasUsageRecords && isFallback(r)) continue;
      const k = keyId(r.key), c = { path, r: { ...told(r, entry) } }, list = copies.get(k);
      if (list) list.push(c); else copies.set(k, [c]);
    }
    const want = totals(Array.from(copies.values(), (c) => this.pick(c)!)), got = totals(merged.values());
    this.recount(merged);
    if (saved.version !== READER_VERSION) this.outdate();
    if (want !== got || Object.keys(this.files).length !== Object.keys(saved.files).length) throw new Error("the imported history differs from the saved one");
  }

  /**
   * Take over what can still be read of another store, which is newer than what this one holds, and return how many files
   * that was. A file whose records all read replaces what is here; one that breaks off joins it. Files still on disk are
   * read again from the start. Only damage is read past; `anyway` reads past every failure, for a run from memory.
   */
  carry(path: string, anyway: boolean): number {
    const from = new DatabaseSync(path, { readOnly: true, timeout: 5000 });
    const queries = new Map<string, StatementSync>();
    /** Every row the query can give up to a damaged page, and whether that was all of them. */
    const read = <T>(rows: T[], sql: string, ...args: (number | string)[]): boolean => {
      try {
        let s = queries.get(sql);
        if (!s) { queries.set(sql, (s = from.prepare(sql))); s.setReturnArrays(true); }
        for (const r of s.iterate(...args)) rows.push(r as unknown as T);
        return true;
      } catch (e) {
        if (!anyway && !isDamage(e) && code(e) !== 1) throw e; // SQLITE_ERROR: no such table
        return false;
      }
    };
    /** A table by its id: past a damaged page from the other end, and between the two ends one id at a time. */
    const table = <T extends [number, ...string[]]>(cols: string): Map<number, T> => {
      const rows: T[] = [], back: T[] = [];
      if (!read(rows, `select ${cols} order by id`)) {
        read(back, `select ${cols} order by id desc`);
        for (let id = (rows.at(-1)?.[0] ?? 0) + 1; id < (back.at(-1)?.[0] ?? 0); id++) read(rows, `select ${cols} where id = ?`, id);
      }
      return new Map([...rows, ...back].map((r) => [r[0], r]));
    };
    type Stored = [...Row, number | null];
    /** A file's records under a key prefix: from both ends, and by each longer prefix for what lies between two damaged pages. */
    const records = (rows: Stored[], file: number, prefix = ""): boolean => {
      const sql = `select ${COLS}, turn from rec where file = ? and key >= ? and key < ? order by key`, before = rows.length;
      if (read(rows, sql, file, prefix, `${prefix}~`)) return true;
      read(rows, `${sql} desc`, file, prefix, `${prefix}~`);
      // A stretch that gives nothing at either end lies on the damaged page itself.
      if (prefix.length < 3 && (!prefix || rows.length > before)) for (const c of KEY_CHARS) records(rows, file, prefix + c);
      return false;
    };
    let carried = 0;
    try {
      const names = table<[number, string]>("id, s from name");
      const more: [number, string][] = [];
      read(more, "select id, s from name order by s"); // the unique index holds every name a second time
      read(more, "select id, s from name order by s desc");
      for (const r of more) names.set(r[0], r);
      const files = table<[number, string, string]>("id, path, state from file");
      this.bulk(true);
      this.sql.exec("drop index rec_key");
      this.tracking = false;
      for (const [theirs, path, state] of files.values()) {
        let e: FileEntry;
        try { e = JSON.parse(state); } catch { continue; }
        const rows: Stored[] = [], known = (r: Stored) => [r[4], r[5], r[12]].every((n) => n == null || names.has(n)), whole = records(rows, theirs) && rows.every(known);
        this.set(path, e.gone ? e : unread(e));
        const id = this.ids.get(path)!, cleared = new Set<string>();
        if (whole) this.q("delete from rec where file = ?").run(id);
        // A rollout archived since the JSON was written has two paths; its usage records replace the older path's stand-ins too.
        if (e.codex?.hasUsageRecords) for (const [p, twin] of this.ids) if (p !== path && basename(p) === basename(path)) this.q(`delete from rec where file = ? and flags & ${FALLBACK}`).run(twin);
        if (!whole && e.codex?.hasUsageRecords) this.q(`delete from rec where file = ? and flags & ${FALLBACK}`).run(id);
        const has = whole ? null : new Set(this.all<[string]>("select key from rec where file = ?", id).map(([k]) => k));
        for (const r of rows) {
          const [, key, n, ts, model, project, ...rest] = r;
          if (has?.has(key) && !known(r)) continue; // a copy without its model or project does not replace one that has them
          if (!whole && !cleared.has(key)) { cleared.add(key); this.q("delete from rec where file = ? and key = ?").run(id, key); }
          const turn = rest.pop() as number | null, name = (n: number | null) => (n == null ? null : this.name(names.get(n)?.[1]));
          this.q("insert or replace into rec values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(id, key, n, ts, name(model) ?? this.name("unknown"), name(project), ...rest, name(turn));
        }
        carried++;
      }
    } finally { this.sql.exec(INDEX); this.bulk(false); this.tracking = true; from.close(); }
    this.starts = startsOf(this.files);
    this.newStarts = false;
    this.rolled.clear();
    this.recount();
    return carried;
  }
}

const isFallback = (r: KeyedRecord) => r.key.startsWith("codex-tc:");

/** A Codex record with the model and folder of its own turn, whose context line can come after it. */
function told(r: KeyedRecord, e: FileEntry): KeyedRecord {
  const turn = r.turnId ? e.codex?.turns[r.turnId] : undefined;
  return turn ? { ...r, model: turn.model ?? r.model, project: turn.cwd ?? r.project } : r;
}

/** Keep a file's copies of one response down to those that can count: the fullest, one per folder, since folders break a tie. */
function addCopy(copies: KeyedRecord[], r: KeyedRecord): boolean {
  const best = copies[0];
  if (best) {
    if (!byFullest(r.tool)) return false;
    const fuller = !best.copied !== !r.copied ? !!best.copied : r.output > best.output;
    if (fuller) copies.length = 0;
    else if (!best.copied !== !r.copied || r.output !== best.output || copies.some((c) => c.project === r.project)) return false;
  }
  copies.push(r);
  return true;
}

/**
 * Responses, times and tokens by tool, model and project, in a form two histories can be compared by. Whole times would
 * sum past 2^53 on a long history, where the order of adding shows; what is under 1,000 s does not.
 */
function totals(records: Iterable<UsageRecord>): string {
  const by = new Map<string, number[]>();
  for (const r of records) {
    const k = JSON.stringify([r.tool, r.model, r.project]), t = by.get(k) ?? [0, 0, 0, 0, 0, 0, 0, 0];
    [1, Math.round(r.ts) % 1e6, r.input, r.cacheRead ?? 0, r.cacheWrite ?? 0, r.cacheWrite1h, r.output, r.inputUnsplit ? 1 : 0].forEach((v, i) => { t[i] += v; });
    by.set(k, t);
  }
  return JSON.stringify([...by].sort(([a], [b]) => (a < b ? -1 : 1)));
}

const DB = "history.db", CACHE_JSON = "history-cache.json";
export const OLD_JSON = "history-cache.old.json";
const BUILDING = /^history-import-(\d+)-.*\.db(-wal|-shm)?$/, ASIDE = /^history-damaged-\d+\.db$/;

/**
 * Open the history in the app's data folder. A deleted file's usage exists only here, so nothing but proven damage moves a
 * store, and nothing is ever deleted: any other failure leaves every file as it is, runs from memory, and the next start
 * tries again. A missing or damaged store is built from history-cache.json (0.5.93 and older) and then from every store
 * set aside, oldest first; the folders bring the rest. It is built in a file of its own that takes the store's name once
 * whole. The JSON is renamed and kept; a return to 0.5.93 starts a new one, which a later version does not import.
 */
export function openHistory(dir: string, log?: Pick<Log, "write">): HistoryDb {
  const at = (name: string) => join(dir, name);
  // Only "no such file" is absence: a file that can't be looked at must not be replaced.
  const has = (name: string) => { try { statSync(at(name)); return true; } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return false; throw e; } };
  const keepJson = () => { try { if (has(CACHE_JSON) && !has(OLD_JSON)) renameSync(at(CACHE_JSON), at(OLD_JSON)); } catch { /* the next start renames it */ } };
  const clear = () => { for (const f of readdirSync(dir)) { const pid = Number(BUILDING.exec(f)?.[1]); if (pid && (pid === process.pid || !alive(pid))) rmSync(at(f), { force: true }); } };
  /** `anyway`: for a run from memory, what can't be read now is left out. The next start tries again. */
  const build = (path: string, anyway = false): HistoryDb => {
    const db = new HistoryDb(path);
    const attempt = (part: () => void) => { try { part(); } catch (e) { if (!anyway) throw e; } };
    try {
      let json = false;
      for (const file of [OLD_JSON, CACHE_JSON]) attempt(() => {
        if (json || !has(file)) return;
        const t0 = performance.now(), saved = parseCache(readFileSync(at(file), "utf8"));
        if (!saved) { log?.write("error", "history-json-damaged", { file }); return; }
        db.import(saved);
        json = true;
        log?.write("info", "history-imported", { file, ms: Math.round(performance.now() - t0), files: Object.keys(db.files).length, records: db.count });
      });
      attempt(() => { for (const file of readdirSync(dir).filter((f) => ASIDE.test(f)).sort()) attempt(() => { const files = db.carry(at(file), anyway); log?.write("info", "history-carried-over", { file, files, records: db.count }); }); });
      if (anyway) attempt(() => { if (has(DB)) db.carry(at(DB), true); });
      db.finish();
      return db;
    } catch (e) { db.close(); throw e; }
  };
  try {
    mkdirSync(dir, { recursive: true });
    if (has(DB)) {
      const cut = readdirSync(dir).find((f) => f.endsWith("-wal") && ASIDE.test(f.slice(0, -4)) && !has(f.slice(0, -4)));
      if (cut && !has(`${DB}-wal`)) renameSync(at(cut), at(`${DB}-wal`));
      try {
        const db = new HistoryDb(at(DB), true);
        keepJson();
        return db;
      } catch (e) {
        if (!isDamage(e)) throw e;
        const aside = `history-damaged-${Date.now()}.db`;
        const moved: string[] = [];
        // The log goes first: one found without its store is from a stop in between, and goes back below.
        try { for (const side of ["-wal", "-shm", ""]) if (has(DB + side)) { renameSync(at(DB + side), at(aside + side)); moved.push(side); } }
        catch (e) { for (const side of moved) renameSync(at(aside + side), at(DB + side)); throw e; } // a store and its log stay together
        log?.write("error", "history-store-set-aside", { file: aside, error: (e as Error).message });
      }
    }
    clear();
    const building = `history-import-${process.pid}-${Date.now()}.db`;
    build(at(building)).close();
    if (has(DB)) throw new Error("another store appeared");
    for (const side of ["-wal", "-shm"]) rmSync(at(DB + side), { force: true }); // a log without its store would replay over this one
    renameSync(at(building), at(DB));
    keepJson();
    return new HistoryDb(at(DB), true);
  } catch (e) {
    log?.write("error", "history-in-memory", { error: (e as Error).message });
    try { clear(); } catch { /* the next start clears it */ }
    return build(":memory:", true);
  }
}

/** The saved cache; null when the text is not one. */
function parseCache(text: string): SavedCache | null {
  try {
    const v = JSON.parse(text);
    return v?.files && typeof v.files === "object" && typeof v.version === "number" ? v : null;
  } catch { return null; }
}
