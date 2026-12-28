// OpenCode, Hermes Agent and Antigravity keep their usage in SQLite databases, not in session files. Each database is
// read whole, read-only, whenever it or its write-ahead log changes. Only usage columns are selected: no message
// text, and none of the tables that hold sign-ins.
import { closeSync, copyFileSync, existsSync, mkdtempSync, openSync, readSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import type { ToolId } from "@shared/types";
import { readAntigravity } from "./antigravity";
import type { KeyedRecord } from "./parse";

/** The database file each SQLite-backed tool keeps at the top of its folder. */
export const DB_FILE: Partial<Record<ToolId, string>> = { opencode: "opencode.db", hermes: "state.db" };
/** Tools that keep one database per conversation: every `*.db` file in the folder is one. */
export const DB_PER_FILE: ReadonlySet<ToolId> = new Set<ToolId>(["antigravity"]);

const n = (v: unknown): number | null => {
  const value = typeof v === "bigint" ? Number(v) : v;
  return typeof value === "number" && value >= 0 && value <= Number.MAX_SAFE_INTEGER ? value : null;
};

// OpenCode's input already excludes cache reads and writes, and its output excludes reasoning, which is billed as output.
const OPENCODE = `select m.id, m.time_created,
  json_extract(m.data, '$.time.created') ts, json_extract(m.data, '$.model.id') model,
  json_extract(m.data, '$.tokens.input') input, json_extract(m.data, '$.tokens.output') output,
  json_extract(m.data, '$.tokens.reasoning') reasoning, json_extract(m.data, '$.tokens.cache.read') cache_read,
  json_extract(m.data, '$.tokens.cache.write') cache_write, s.directory
  from (select id, time_created, session_id, case when json_valid(data, 6) then data end as data
        from session_message where type in ('assistant', 'compaction')) m
  left join session_v2 s on s.id = m.session_id`;

// Hermes keeps one row per session, model, provider and task, with input net of cache and output including reasoning.
const HERMES = `select u.session_id, u.model, u.billing_provider, u.billing_base_url, u.billing_mode, u.task,
  u.input_tokens, u.output_tokens, u.cache_read_tokens, u.cache_write_tokens, u.last_seen, s.cwd
  from session_model_usage u left join sessions s on s.id = u.session_id`;

/** The table or column a failed read names as missing, never a row value; null for any other failure. */
export function missingName(message: string): string | null {
  const m = /no such (table|column): ([\w.]{1,80})/.exec(message);
  return m ? `${m[1]} ${m[2]}` : null;
}

const DB_REASON: Record<number, string> = { 3: "permission denied", 5: "locked by another program", 6: "locked by another program", 11: "not a database", 23: "permission denied", 26: "not a database" };

/** Why a database read failed, in words Toolstat chooses: SQLite's own message can carry the file's path. */
export function dbFailure(e: unknown): string {
  const missing = missingName(e instanceof Error ? e.message : "");
  if (missing) return `missing ${missing}`;
  const code = (e as { errcode?: unknown })?.errcode;
  return (typeof code === "number" && DB_REASON[code & 0xff]) || "couldn't be read";
}

const sizeOf = (path: string): number | null => {
  try { return statSync(path).size; }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
};

/** Only WAL databases can be read without a lock when the log is absent. Leave rollback journals to SQLite. */
function usesWal(path: string): boolean {
  const fd = openSync(path, "r"), versions = Buffer.alloc(2);
  try { return readSync(fd, versions, 0, 2, 18) === 2 && versions[0] === 2 && versions[1] === 2; }
  finally { closeSync(fd); }
}

/**
 * Runs `read` on a history database opened read-only without writing beside it: a read-only
 * connection to a WAL-mode database creates a missing `-shm` file, and a missing `-wal` file, and leaves them behind
 * (measured on Windows, Node 24). With both present the connection
 * shares them. With no log, or an empty one, the file holds every row and is opened as immutable. A log with no `-shm`
 * is read from a copy of both in a temporary folder.
 */
function withDb<T>(path: string, read: (db: DatabaseSync) => T): T {
  let at: string | URL = path, copy: string | null = null;
  const wal = sizeOf(`${path}-wal`), shared = wal != null && existsSync(`${path}-shm`);
  try {
    if (!shared && wal) {
      copy = mkdtempSync(join(tmpdir(), "toolstat-db-"));
      at = join(copy, basename(path));
      copyFileSync(path, at);
      copyFileSync(`${path}-wal`, `${at}-wal`);
    } else if (!shared && usesWal(path)) {
      at = pathToFileURL(path);
      at.searchParams.set("immutable", "1");
    }
    // This read runs on the main thread. A busy writer must not hold up the other tools or the window.
    const db = new DatabaseSync(at, { readOnly: true, timeout: 50 });
    try { return read(db); } finally { db.close(); }
  } finally {
    if (copy) rmSync(copy, { recursive: true, force: true });
  }
}

/** The usage records of one database, how many rows were read, and how many lacked a required figure. */
export function readDb(tool: ToolId, path: string): { records: KeyedRecord[]; rows: number; skipped: number } {
  return withDb(path, (db) => {
    if (tool === "antigravity") return readAntigravity(db, path);
    // Reading an unsafe integer as a number throws before we can skip the damaged row.
    const statement = db.prepare(tool === "opencode" ? OPENCODE : HERMES);
    statement.setReadBigInts(true);
    const records: KeyedRecord[] = [];
    let skipped = 0, rows = 0;
    if (tool === "opencode") {
      for (const r of statement.iterate()) {
        rows++;
        const input = n(r.input), output = n(r.output), ts = n(r.ts) ?? n(r.time_created);
        if (input == null || output == null || ts == null) { skipped++; continue; }
        const cacheRead = n(r.cache_read), cacheWrite = n(r.cache_write), out = output + (n(r.reasoning) ?? 0);
        if (n(out) == null) { skipped++; continue; }
        if (input + out + (cacheRead ?? 0) + (cacheWrite ?? 0) === 0) continue;
        records.push({ key: `opencode:${r.id}`, ts, tool, model: typeof r.model === "string" && r.model ? r.model : "unknown", project: typeof r.directory === "string" && r.directory ? r.directory : null, input, cacheRead, cacheWrite, cacheWrite1h: 0, output: out });
      }
    } else if (tool === "hermes") {
      for (const r of statement.iterate()) {
        rows++;
        const input = n(r.input_tokens), output = n(r.output_tokens), last = n(r.last_seen);
        if (input == null || output == null || last == null || n(last * 1000) == null) { skipped++; continue; }
        const cacheRead = n(r.cache_read_tokens), cacheWrite = n(r.cache_write_tokens);
        if (input + output + (cacheRead ?? 0) + (cacheWrite ?? 0) === 0) continue;
        records.push({ key: `hermes:${r.session_id}:${r.model}:${r.billing_provider}:${r.billing_base_url}:${r.billing_mode}:${r.task}`, ts: Math.round(last * 1000), tool, model: typeof r.model === "string" && r.model ? r.model : "unknown", project: typeof r.cwd === "string" && r.cwd ? r.cwd : null, input, cacheRead, cacheWrite, cacheWrite1h: 0, output });
      }
    }
    return { records, rows, skipped };
  });
}
