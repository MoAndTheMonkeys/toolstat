// Incremental reader of the tools' history folders. Unchanged files are skipped, appended files are read
// from where the last read stopped, and only complete lines are consumed.
import { createHash, type Hash } from "node:crypto";
import { createReadStream, lstatSync, promises as fsp, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { DB_TOOLS, TOOL_NAMES, type DbError, type ToolId } from "@shared/types";
import type { HistoryDb } from "./db";
import {
  type CodexState,
  type KeyedRecord,
  type LineTool,
  type MuseState,
  newCodexState,
  newCounters,
  newMuseState,
  grokProject,
  parseLine,
  LONG_PREFIX,
  samePath,
} from "./parse";
import { DB_FILE, dbFailure, missingName, readDb } from "./sqlite";

/**
 * How long a database that failed to read waits before it is tried again unchanged. A lock or missing tables clear with a
 * write, which changes the file and brings it back at once; one that stays broken costs a read on the main process
 * at a walk at most every 10 minutes.
 */
export const RETRY_FAILED_MS = 10 * 60_000;

/** Bump when parsing rules change so cached results are rebuilt. */
export const READER_VERSION = 17;

export interface FileEntry {
  tool: ToolId;
  size: number;
  mtimeMs: number;
  /** A restored file can keep its modified time but still have a new change time. */
  ctimeMs?: number;
  ino: number;
  /** Bytes consumed, always at a line boundary. */
  offset: number;
  /** Hash of every byte before `offset`, to tell a pure append from any rewrite; a database's, of the records read. */
  prefixHash: string;
  /** Read by a quick read that trusted the append; the next full read checks the whole prefix. */
  unchecked?: boolean;
  /** Lines before `offset` that were malformed or missing a required usage field. */
  skipped: number;
  /** Non-empty lines (a database: rows) before `offset`; absent when an older reader read the file, so its share is unknown. */
  lines?: number;
  /** Lines with a token field under a discriminator the reader doesn't know, by that discriminator. */
  unknown?: Record<string, number>;
  /** The newest tool version the file names. */
  version?: string;
  /** A database read that failed, on its schema or otherwise. The usage last read is kept. */
  dbError?: DbError;
  /** When the failed read was tried, epoch milliseconds. */
  failedAt?: number;
  codex?: CodexState;
  muse?: MuseState;
  /** Grok, Kimi and Pi: the session's working folder, which their usage lines do not carry. */
  project?: string | null;
  /** Pi: when a forked session began; its entries from before are its parent's. */
  forkedAt?: number;
  /** Deleted after it was read, from a folder still allowed: a tool's own cleanup does not erase usage already read. */
  gone?: true;
}

export const skippedLines = (db: Pick<HistoryDb, "files">): number => Object.values(db.files).reduce((s, f) => s + f.skipped, 0);

export interface Source {
  tool: ToolId;
  dir: string;
  /** File name test. */
  match: (name: string) => boolean;
  /** A SQLite-backed tool's database at the top of `dir`; it is the only file read. */
  db?: string;
}

/** A file's stat; a database counts its write-ahead log too, where new rows land first. */
export async function statPath(path: string, tool: ToolId): Promise<Pick<FileEntry, "size" | "mtimeMs" | "ctimeMs" | "ino">> {
  const st = await fsp.stat(path);
  if (!DB_TOOLS.has(tool)) return { size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, ino: st.ino };
  const wal = await fsp.stat(`${path}-wal`).catch(() => null);
  return { size: st.size + (wal?.size ?? 0), mtimeMs: Math.max(st.mtimeMs, wal?.mtimeMs ?? 0), ino: st.ino };
}

/** Hash the first `end` bytes into `h` (a streamed read). */
async function hashPrefix(path: string, end: number, h: Hash): Promise<void> {
  if (end <= 0) return;
  await new Promise<void>((resolve, reject) => {
    const st = createReadStream(path, { start: 0, end: end - 1, highWaterMark: 1 << 20 });
    st.on("data", (d) => h.update(d as Buffer));
    st.on("end", () => resolve());
    st.on("error", reject);
  });
}

/** Folder reads and stats one listing keeps in flight: enough to keep libuv's threads busy, far below an open-file limit. */
const LIST_AT_ONCE = 16;

type Listed = { path: string } & Awaited<ReturnType<typeof statPath>>;

/** Recursively list matching files with their stat, in depth-first directory order. Missing folders are an empty list. */
export async function listFiles(src: Source, onFailure?: (path: string, e: unknown) => void): Promise<Listed[]> {
  if (src.db) {
    const path = join(src.dir, src.db);
    try { return [{ path, ...(await statPath(path, src.tool)) }]; } catch (e) { onFailure?.(path, e); return []; }
  }
  let active = 0;
  const waiting: (() => void)[] = [];
  async function limited<T>(f: () => Promise<T>): Promise<T> {
    if (active < LIST_AT_ONCE) active++;
    else await new Promise<void>((go) => waiting.push(go));
    try { return await f(); } finally { const next = waiting.shift(); if (next) next(); else active--; }
  }
  async function walk(dir: string, depth: number): Promise<Listed[]> {
    if (depth > 8) return [];
    let entries;
    try {
      entries = await limited(() => fsp.readdir(dir, { withFileTypes: true }));
    } catch (e) {
      onFailure?.(dir, e);
      return [];
    }
    const found = await Promise.all(entries.map(async (e): Promise<Listed[]> => {
      const p = join(dir, e.name);
      if (e.isDirectory()) return walk(p, depth + 1);
      if (!e.isFile() || !src.match(e.name)) return [];
      try {
        return [{ path: p, ...(await limited(() => statPath(p, src.tool))) }];
      } catch (err) {
        onFailure?.(p, err);
        return [];
      }
    }));
    return found.flat();
  }
  return walk(src.dir, 0);
}

/** Read complete lines from `start`; returns the new offset (just after the last newline). */
export async function readLines(path: string, start: number, onLine: (line: string) => void, onConsumed?: (bytes: Buffer) => void): Promise<number> {
  return new Promise((resolve, reject) => {
    let offset = start;
    let pending: Buffer[] = [];
    const stream = createReadStream(path, { start, highWaterMark: 1 << 20 });
    stream.on("data", (chunk: Buffer | string) => {
      try {
        const buf = chunk as Buffer;
        let from = 0;
        for (;;) {
          const nl = buf.indexOf(10, from);
          if (nl < 0) break;
          const line = pending.length ? Buffer.concat([...pending, buf.subarray(from, nl + 1)]) : buf.subarray(from, nl + 1);
          pending = [];
          // Skip a UTF-8 BOM only for decoding. The offset and prefix hash still include its three bytes.
          const bom = offset === 0 && line[0] === 0xef && line[1] === 0xbb && line[2] === 0xbf ? 3 : 0;
          if (line.length > bom + 1) onLine(line.toString("utf8", bom, line.length - 1));
          onConsumed?.(line);
          offset += line.length;
          from = nl + 1;
        }
        if (from < buf.length) pending.push(from === 0 ? buf : Buffer.from(buf.subarray(from)));
      } catch (e) {
        stream.destroy();
        reject(e);
      }
    });
    stream.on("end", () => resolve(offset));
    stream.on("error", reject);
  });
}

export interface ScanProgress {
  filesTotal: number;
  filesDone: number;
}

export interface ScanResult {
  cache: HistoryDb;
  changed: boolean;
  errors: string[];
}

/** Each file's hash state at its read offset, kept in memory for quick reads; never saved. */
export const running = new Map<string, { offset: number; h: Hash }>();

/**
 * Bring the store up to date with the files on disk. Newest files first, so recent usage appears early.
 * `onProgress` is called every 10 files and at the end.
 */
const FILE_REASON: Record<string, string> = { ENOENT: "gone", EACCES: "permission denied", EPERM: "permission denied", EISDIR: "a folder, not a file", EMFILE: "too many files open", ENFILE: "too many files open" };

/** Why a history file failed to read, in words Toolstat chooses: the system's message names the full path. */
export function fileFailure(e: unknown): string {
  const code = (e as { code?: unknown })?.code;
  if (e instanceof RangeError) return "a line too long to read";
  return (typeof code === "string" && FILE_REASON[code]) || "couldn't be read";
}

export async function scan(
  sources: Source[],
  cache: HistoryDb,
  onProgress?: (p: ScanProgress) => void,
  opts: { quick?: boolean; paths?: { path: string; tool: ToolId }[]; now?: number; keep?: boolean } = {},
): Promise<ScanResult> {
  const now = opts.now ?? Date.now();
  const errors: string[] = [];
  const listed: (Listed & { tool: ToolId })[] = [];
  const allowed = (path: string, tool: ToolId) => sources.some((s) => s.tool === tool && inside(path, s.dir));
  const unread = new Set<string>();
  const failed = (path: string, tool: ToolId, e: unknown) => {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    unread.add(`${tool}|${resolve(path)}`);
    errors.push(`${TOOL_NAMES[tool]} ${DB_TOOLS.has(tool) ? "database" : "folder"}: ${fileFailure(e)}`);
  };
  // A live read checks only the files the watcher saw grow; a full read lists every allowed folder.
  if (opts.paths) for (const p of opts.paths) {
    if (!allowed(p.path, p.tool)) continue; // a watcher can finish its stat after the folder was unticked
    try { listed.push({ path: p.path, ...(await statPath(p.path, p.tool)), tool: p.tool }); } catch (e) { failed(p.path, p.tool, e); }
  }
  else for (const src of sources) for (const f of await listFiles(src, (path, e) => failed(path, src.tool, e))) listed.push({ ...f, tool: src.tool });
  listed.sort((a, b) => b.mtimeMs - a.mtimeMs);
  let changed = false;
  const seen = new Set<string>();
  let done = 0;
  for (const f of listed) {
    seen.add(f.path);
    // A file back at a deleted file's path is read from the start.
    const prev = cache.files[f.path];
    // The person may have picked just one Kimi agent, below the session's state file.
    const projectAllowed = f.tool !== "kimi" || allowed(kimiStatePath(f.path), "kimi");
    // A partial state file can finish writing without a change to wire.jsonl.
    const recovered = projectAllowed && f.tool === "kimi" && prev?.tool === "kimi" && !prev.project ? sessionProject("kimi", f.path) : null;
    const old = prev?.gone || (!projectAllowed && prev?.project) || recovered ? undefined : prev;
    // A tool's one database can change in place without moving its size or time, so every full read rereads it. A
    // folder of conversation databases is too large for that (agy's: over a gigabyte), and agy writes through the log.
    // A database that failed to read is tried again when it changes, and otherwise at most every RETRY_FAILED_MS.
    const due = old?.dbError ? Math.abs(now - (old.failedAt ?? 0)) >= RETRY_FAILED_MS : !!DB_FILE[f.tool];
    const recheck = !opts.quick && (old?.unchecked || due);
    if (old && (old.tool === f.tool || allowed(f.path, old.tool)) && old.ino === f.ino && old.size === f.size && old.mtimeMs === f.mtimeMs && old.ctimeMs === f.ctimeMs && !recheck) {
      done++;
      continue;
    }
    if (DB_TOOLS.has(f.tool)) {
      let got: ReturnType<typeof readDb> | undefined;
      try { got = readDb(f.tool, f.path); }
      catch (e) {
        const missing = missingName((e as Error).message);
        const dbError: DbError = missing ? { kind: "schema", missing } : { kind: "unreadable" };
        errors.push(`${TOOL_NAMES[f.tool]} database: ${dbFailure(e)}`);
        // The usage last read stays, a deleted file's too; the entry follows the file, so an unchanged one waits to be tried again.
        const prev = cache.files[f.path];
        if (JSON.stringify(prev?.dbError) !== JSON.stringify(dbError) || prev?.gone) changed = true;
        cache.set(f.path, { tool: f.tool, size: f.size, mtimeMs: f.mtimeMs, ino: f.ino, offset: 0, prefixHash: prev?.prefixHash ?? "", skipped: prev?.skipped ?? 0, ...(prev?.lines != null ? { lines: prev.lines } : {}), dbError, failedAt: now });
      }
      if (got) {
        const prefixHash = createHash("sha1").update(JSON.stringify(got.records)).digest("hex");
        const entry: FileEntry = { tool: f.tool, size: f.size, mtimeMs: f.mtimeMs, ino: f.ino, offset: 0, prefixHash, skipped: got.skipped, lines: got.rows };
        if (old?.tool === f.tool && old.skipped === got.skipped && old.lines === got.rows && !old.dbError && old.prefixHash === prefixHash) cache.set(f.path, entry);
        else { cache.put(f.path, entry, got.records); changed = true; }
      }
      done++;
      if (onProgress && (done % 10 === 0 || done === listed.length)) onProgress({ filesTotal: listed.length, filesDone: done });
      continue;
    }
    // Continue from the last read only when the file grew and the bytes already read are unchanged;
    // anything else (rewritten, truncated, replaced) is read again from the start.
    // A file an older reader read has no line counts, so it is read again from the start once to gain them.
    let same = !!old && old.ino === f.ino && old.tool === f.tool && old.lines != null && (f.size > old.size || (!!old.unchecked && f.size === old.size));
    let h = createHash("sha1");
    // A quick read (a watched file grew) trusts the append and continues the hash it kept in memory, so it
    // never rereads the prefix; the hash then covers the file as read, and the next full read checks it.
    const kept = opts.quick && same ? running.get(f.path) : undefined;
    if (kept && kept.offset === old!.offset) h = kept.h.copy();
    else if (same) {
      try {
        await hashPrefix(f.path, old!.offset, h);
        same = h.copy().digest("hex") === old!.prefixHash;
      } catch { same = false; }
      if (!same) h = createHash("sha1");
    }
    const entry: FileEntry = same
      ? { ...old!, codex: old!.codex ? structuredClone(old!.codex) : undefined, muse: old!.muse ? { ...old!.muse } : undefined }
      : { tool: f.tool, size: 0, mtimeMs: 0, ino: f.ino, offset: 0, prefixHash: "", skipped: 0, lines: 0, codex: f.tool === "codex" ? newCodexState() : undefined, muse: f.tool === "muse" ? newMuseState() : undefined, project: projectAllowed ? recovered ?? sessionProject(f.tool, f.path) : null };
    const counters = newCounters(), records: KeyedRecord[] = [];
    const session = f.tool === "kimi" ? kimiSession(f.path) : "";
    const tool = f.tool as LineTool;
    let lines = 0, read = false;
    try {
      entry.offset = await readLines(f.path, entry.offset, (line) => {
        lines++;
        const got = parseLine(tool, line, entry, session, counters);
        if (Array.isArray(got)) records.push(...got);
        else if (got) records.push(got);
      }, (bytes) => h.update(bytes));
      entry.skipped += counters.malformed + counters.incomplete;
      entry.lines = (entry.lines ?? 0) + lines;
      if (counters.unknownType) {
        const unknown: Record<string, number> = Object.assign(Object.create(null), entry.unknown);
        for (const [k, n] of Object.entries(counters.unknownType)) unknown[k] = (unknown[k] ?? 0) + n;
        entry.unknown = unknown;
      }
      if (counters.version) entry.version = counters.version;
      running.set(f.path, { offset: entry.offset, h: h.copy() });
      entry.unchecked = !!kept || undefined;
      entry.prefixHash = h.digest("hex");
      entry.size = f.size;
      entry.mtimeMs = f.mtimeMs;
      entry.ctimeMs = f.ctimeMs;
      read = true;
    } catch (e) {
      const dir = sources.find((s) => s.tool === f.tool && inside(f.path, s.dir))?.dir;
      errors.push(`${TOOL_NAMES[f.tool]} ${dir ? relative(dir, f.path).replace(/\\/g, "/") : basename(f.path)}: ${fileFailure(e)}`);
    }
    // Outside the try: a store that can't be written is no unreadable file.
    if (read) { cache.put(f.path, entry, records, same); changed = true; }
    done++;
    if (onProgress && (done % 10 === 0 || done === listed.length)) onProgress({ filesTotal: listed.length, filesDone: done });
  }
  // Codex moves old rollouts from sessions to archived_sessions under the same name: the moved file replaces the kept one.
  const codexNames = new Set([...seen].filter((p) => cache.files[p]?.tool === "codex").map((p) => basename(p)));
  for (const p of opts.paths || opts.keep ? [] : Object.keys(cache.files)) {
    if (seen.has(p)) continue;
    running.delete(p);
    const moved = cache.files[p].tool === "codex" && codexNames.has(basename(p));
    if (!moved && allowed(p, cache.files[p].tool)) {
      // A failure to list a folder tells us nothing about which of its files still exist.
      if (unread.size) {
        let at = resolve(p);
        while (!unread.has(`${cache.files[p].tool}|${at}`) && dirname(at) !== at) at = dirname(at);
        if (unread.has(`${cache.files[p].tool}|${at}`)) continue;
      }
      if (!cache.files[p].gone) { cache.set(p, { ...cache.files[p], gone: true }); changed = true; }
    } else {
      // A folder the user no longer allows: its usage leaves with it.
      cache.drop(p);
      changed = true;
    }
  }
  onProgress?.({ filesTotal: listed.length, filesDone: listed.length });
  return { cache, changed, errors };
}

const DRIVE = /^[A-Za-z]:[\\/]/;

/**
 * An existing Windows path with each 8.3 short segment (one holding "~") replaced by its long name. Every other
 * segment keeps its spelling, so junctions, subst and mapped drives keep their names. Any other path comes back as given.
 */
export function longPath(p: string): string {
  if (!p.includes("~") || !DRIVE.test(p)) return p;
  let out = p.slice(0, 3);
  try {
    for (const seg of p.slice(3).split(/[\\/]+/).filter(Boolean)) {
      out = join(out, seg);
      if (!seg.includes("~")) continue;
      const parent = dirname(out), st = lstatSync(out, { bigint: true });
      if (st.isSymbolicLink()) {
        // realpath gives a link its target's name; a link's own long name is the one link in its folder with its file id
        const same = st.ino ? readdirSync(parent, { withFileTypes: true }).filter((e) => e.isSymbolicLink() && lstatSync(join(parent, e.name), { bigint: true }).ino === st.ino) : [];
        if (same.length !== 1) return p;
        out = join(parent, same[0].name);
      } else out = join(parent, basename(realpathSync.native(out)));
    }
  } catch { return p; }
  return out;
}

const longNames = new Map<string, string>();

const within = (path: string, dir: string) => { const r = relative(dir, path); return !!r && r.split(/[\\/]/)[0] !== ".." && !isAbsolute(r); };
/** Inside the allowed folder, whichever of its long or 8.3 short names either side was written with. */
const inside = (path: string, dir: string) => within(path, dir) || within(path, longPath(dir)) || within(join(longPath(dirname(path)), basename(path)), longPath(dir));

/**
 * One spelling per Windows folder: tools write the same project as F:/Code/x or F:\Code\x, with the drive
 * letter in either case, or under its 8.3 short name. Other paths keep their spelling, without a trailing separator.
 */
export function normalizeProject(p: string | null): string | null {
  if (!p) return p;
  if (LONG_PREFIX.test(p)) {
    const plain = p.slice(4);
    if (DRIVE.test(plain)) p = plain;
    else if (/^UNC\\/i.test(plain)) p = "\\\\" + plain.slice(4);
  }
  if (DRIVE.test(p)) {
    const n = (p[0].toUpperCase() + p.slice(1).replace(/\//g, "\\")).replace(/^(.{3,}?)\\+$/, "$1"); // a drive root keeps its backslash
    // shortcut: a folder missing at its first read keeps its short name until restart; drop the memo if that shows.
    if (n.includes("~") && !longNames.has(n)) longNames.set(n, longPath(n));
    return longNames.get(n) ?? n;
  }
  return p.length > 1 ? p.replace(/(.)\/+$/, "$1") : p;
}

/** A drive root, "/" or a home folder: a session started there is not a project, so nothing rolls up to it. */
function isRootOrHome(p: string): boolean {
  const ps = samePath(p).split(/[\\/]+/).filter(Boolean);
  const rest = /^[a-z]:$/i.test(ps[0] ?? "") ? ps.slice(1) : ps;
  return rest.length === 0 || (rest.length === 1 && rest[0] === "root") || (rest.length === 2 && /^(home|users)$/i.test(rest[0]));
}

/** Claude Code files a session under projects/<the folder it started in, every other character a dash>/. */
const claudeEncode = (p: string) => p.replace(/[^A-Za-z0-9]/g, "-").toLowerCase();

/**
 * The session folder of a Claude file: the folder right under `projects`, so a subagent's folder below it is not a
 * new start folder. A file outside any `projects` folder offers every folder of its path.
 */
function claudeFolders(path: string): string[] {
  const segs = dirname(path).split(/[\\/]+/).map((s) => s.toLowerCase()), at = segs.lastIndexOf("projects");
  return at >= 0 && at < segs.length - 1 ? [segs[at + 1]] : segs;
}

/** Every folder a Claude Code or Codex session started in, from where Claude files its sessions and Codex's session lines. */
interface Starts { claude: Set<string>; codex: Map<string, string> }
export function startsOf(files: Record<string, FileEntry>): Starts {
  const claude = new Set<string>(), codex = new Map<string, string>();
  for (const [path, e] of Object.entries(files)) {
    if (e.tool === "claude") for (const seg of claudeFolders(path)) claude.add(seg);
    const cwd = normalizeProject(e.codex?.sessionCwd ?? null);
    if (cwd) { const k = samePath(cwd), had = codex.get(k); if (had == null || cwd < had) codex.set(k, cwd); }
  }
  return { claude, codex };
}

/**
 * The project of a response: the nearest folder, from where it was made upward, that a session started in. A tool
 * keeps working where the user started it, so `kites\string` belongs to `kites`; a folder with sessions of its
 * own stays its own project. Nothing rolls up to a drive root or a home folder.
 */
export function startFolder(cwd: string | null, s: Starts): string | null {
  if (!cwd) return cwd;
  for (let p = cwd; ; ) {
    if (isRootOrHome(p)) return cwd;
    const codex = s.codex.get(samePath(normalizeProject(p)!));
    if (codex) return codex;
    if (s.claude.has(claudeEncode(p.replace(LONG_PREFIX, "")))) return p;
    // A recorded path keeps the separators of the system that wrote it, whatever system reads it.
    const up = p.slice(0, Math.max(0, p.lastIndexOf("/"), p.lastIndexOf("\\")));
    if (up === p) return cwd;
    p = up;
  }
}

/** A Kimi wire file sits at <session>/agents/<agent>/wire.jsonl. */
const kimiSession = (path: string) => basename(dirname(dirname(dirname(path))));
const kimiStatePath = (path: string) => join(dirname(dirname(dirname(path))), "state.json");

/** The working folder of a Grok or Kimi session, from where the file sits; null for other tools or when unknown. */
export function sessionProject(tool: ToolId, path: string): string | null | undefined {
  if (tool === "grok") return grokProject(basename(dirname(dirname(path))));
  if (tool !== "kimi") return undefined;
  try {
    const cwd = JSON.parse(readFileSync(kimiStatePath(path), "utf8"))?.cwd;
    return typeof cwd === "string" && cwd ? cwd : null;
  } catch { return null; }
}

/** A Muse subagent (<session>/subagent/<id>/session.jsonl) records no workspace; it takes its parent session's. */
export const museParent = (path: string) => join(dirname(dirname(dirname(path))), "session.jsonl");
