import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { readAntigravity } from "../src/main/history/antigravity";
import { readHealth, WINDOW_LINES } from "../src/main/history/health";
import { HistoryDb, keyId } from "../src/main/history/db";
import { RETRY_FAILED_MS, scan, type FileEntry, type Source } from "../src/main/history/scan";
import { readDb } from "../src/main/history/sqlite";
import { historyDirs } from "../src/main/tools";
import { agyDb, agyStep, blob, CASCADE, gen, num, PROJ, stats, varint } from "./agy-db";

let dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "toolstat-agy-")); dirs.push(d); return d; };
afterEach(async () => { for (const d of dirs) await rm(d, { recursive: true, force: true, maxRetries: 5 }); dirs = []; });

describe("Antigravity history (agy conversation databases)", () => {
  it("one record per model call, from the planner step, with the generator's model and the workspace as project", () => {
    const d = tmp();
    agyDb(d);
    const { records, rows, skipped } = readDb("antigravity", join(d, `${CASCADE}.db`));
    expect([rows, skipped]).toEqual([7, 2]);
    expect(records.map((r) => [r.key, r.ts, r.model, r.project, r.input, r.cacheRead, r.cacheWrite, r.output])).toEqual([
      [`antigravity:${CASCADE}:1`, 1792000005250, "gemini-test-flash", PROJ, 1200, 4000, 0, 300],
      [`antigravity:${CASCADE}:3`, 1792000009250, "gemini-test-flash", PROJ, 50, 4100, 7, 20],
    ]);
    expect(JSON.stringify(records)).not.toMatch(/private|secret|Display/);
  });

  it("skips a time that overflows when converted to milliseconds", () => {
    const d = tmp(), db = agyDb(d, CASCADE, PROJ, true);
    db.prepare("update steps set metadata = ? where idx = 1").run(agyStep({ made: 10 ** 15, usage: stats({ input: 2, output: 1 }) }));
    db.close();
    const { records, skipped } = readDb("antigravity", join(d, `${CASCADE}.db`));
    expect(records.map((r) => r.input)).toEqual([50]);
    expect(skipped).toBe(3);
  });

  it("a call whose model number no generator names reads as unknown", () => {
    const d = tmp(), db = agyDb(d, CASCADE, PROJ, true);
    db.exec("delete from gen_metadata");
    db.close();
    expect(readDb("antigravity", join(d, `${CASCADE}.db`)).records.map((r) => r.model)).toEqual(["unknown", "unknown"]);
  });

  it("a call whose model number two generators name differently reads as unknown", () => {
    const d = tmp(), db = agyDb(d, CASCADE, PROJ, true);
    db.prepare("insert into gen_metadata (idx, data) values (?, ?)").run(2, gen([8], stats({ input: 1, output: 1 }), "gemini-test-pro"));
    db.close();
    expect(readDb("antigravity", join(d, `${CASCADE}.db`)).records.map((r) => [r.key, r.model])).toEqual([
      [`antigravity:${CASCADE}:1`, "gemini-test-flash"],
      [`antigravity:${CASCADE}:3`, "unknown"],
    ]);
  });

  it("reading leaves agy's folder as it was, with or without a log and its -shm, and reads the rows in the log", () => {
    const late = agyStep({ made: 1792000020, done: 1792000021, usage: stats({ input: 1, output: 2 }) });
    const withLog = (d: string) => { const db = agyDb(d, CASCADE, PROJ, true); db.exec("pragma wal_autocheckpoint = 0"); db.prepare("insert into steps (idx, step_type, metadata) values (7, 15, ?)").run(late); return db; };
    const states: Record<string, (d: string) => DatabaseSync | void> = {
      "no log": (d) => { agyDb(d); },
      "an empty log, no -shm": (d) => { agyDb(d); writeFileSync(join(d, `${CASCADE}.db-wal`), ""); },
      "a log and its -shm, agy still open": withLog,
      "a log with no -shm": (d) => {
        const src = tmp(), db = withLog(src);
        for (const end of [".db", ".db-wal"]) writeFileSync(join(d, `${CASCADE}${end}`), readFileSync(join(src, `${CASCADE}${end}`)));
        db.close();
      },
    };
    for (const [state, make] of Object.entries(states)) {
      const d = tmp(), open = make(d), files = () => readdirSync(d).map((f) => `${f}:${statSync(join(d, f)).size}`).sort();
      const before = files();
      const keys = readDb("antigravity", join(d, `${CASCADE}.db`)).records.map((r) => r.key);
      expect({ state, files: files() }).toEqual({ state, files: before });
      expect({ state, late: keys.includes(`antigravity:${CASCADE}:7`) }).toEqual({ state, late: state.startsWith("a log") });
      open?.close();
    }
  });

  it("a log that cannot be copied leaves no copy of the conversation in the temp folder", () => {
    const d = tmp(), temp = tmp(), saved = { TMP: process.env.TMP, TEMP: process.env.TEMP, TMPDIR: process.env.TMPDIR };
    mkdirSync(join(d, `${CASCADE}.db`));
    writeFileSync(join(d, `${CASCADE}.db-wal`), "a log with rows");
    Object.assign(process.env, { TMP: temp, TEMP: temp, TMPDIR: temp });
    try {
      expect(() => readDb("antigravity", join(d, `${CASCADE}.db`))).toThrow();
      expect(readdirSync(temp)).toEqual([]);
    } finally {
      for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });

  it("a folder of conversations: each database is read once, and a full read rereads only the one that changed", async () => {
    const d = tmp(), other = "0f0e0d0c-0000-4000-8000-000000000002";
    agyDb(d);
    const db = agyDb(d, other, join(tmpdir(), "other"), true);
    const src: Source = { tool: "antigravity", dir: d, match: (n) => n.endsWith(".db") };
    const first = await scan([src], new HistoryDb());
    expect(Object.keys(first.cache.files).sort()).toEqual([join(d, `${CASCADE}.db`), join(d, `${other}.db`)].sort());
    expect(first.cache.merged().size).toBe(4);
    const entries = { ...first.cache.files }, again = await scan([src], first.cache);
    expect(again.changed).toBe(false);
    for (const p of Object.keys(entries)) expect(again.cache.files[p]).toBe(entries[p]);
    db.prepare("insert into steps (idx, step_type, metadata) values (7, 15, ?)").run(agyStep({ cascade: other, made: 1792000020, done: 1792000021, usage: stats({ input: 1, output: 2 }) }));
    const full = await scan([src], again.cache);
    expect(full.changed).toBe(true);
    expect(full.cache.files[join(d, `${CASCADE}.db`)]).toBe(entries[join(d, `${CASCADE}.db`)]);
    expect(full.cache.merged().get(keyId(`antigravity:${other}:7`))?.output).toBe(2);
    db.close();
    rmSync(join(d, `${other}.db`)); rmSync(join(d, `${other}.db-wal`), { force: true }); rmSync(join(d, `${other}.db-shm`), { force: true });
    const gone = await scan([src], full.cache);
    expect(gone.cache.files[join(d, `${other}.db`)].gone).toBe(true);
    expect(gone.cache.merged().size).toBe(5);
  });

  it("looks in agy's own folder and in each T3 Code profile's agy conversations that exist", () => {
    const home = tmp(), key = process.platform === "win32" ? "USERPROFILE" : "HOME", was = process.env[key];
    const acp = join(home, ".t3", "userdata", "providers", "antigravity");
    mkdirSync(join(acp, "p1", "antigravity-acp", "conversations"), { recursive: true });
    mkdirSync(join(acp, "p2"), { recursive: true });
    process.env[key] = home;
    try {
      expect(historyDirs("antigravity")).toEqual([join(home, ".gemini", "antigravity-cli", "conversations"), join(acp, "p1", "antigravity-acp", "conversations")]);
    } finally { process.env[key] = was; }
  });

  it("a conversation that failed to read is tried again when it changes, or unchanged after ten minutes, not at every full read", async () => {
    const d = tmp(), path = join(d, `${CASCADE}.db`);
    agyDb(d);
    const good = readFileSync(path), { mtime } = statSync(path);
    // The same file, unreadable: as agy's database looks while it is locked or before its tables exist.
    const broken = () => { writeFileSync(path, Buffer.alloc(good.length)); utimesSync(path, mtime, mtime); };
    const src: Source = { tool: "antigravity", dir: d, match: (n) => n.endsWith(".db") };
    const t0 = 1_800_000_000_000, minute = 60_000;
    broken();
    const failed = await scan([src], new HistoryDb(), undefined, { now: t0 });
    expect([failed.cache.files[path].dbError, failed.errors.length]).toEqual([{ kind: "unreadable" }, 1]);
    // Unchanged a minute later: not tried, so nothing new to report.
    expect((await scan([src], failed.cache, undefined, { now: t0 + minute })).errors).toEqual([]);
    // Unchanged ten minutes later: tried again.
    const later = await scan([src], failed.cache, undefined, { now: t0 + RETRY_FAILED_MS });
    expect([later.errors.length, later.cache.files[path].failedAt]).toEqual([1, t0 + RETRY_FAILED_MS]);
    // Readable again in place, same size and time: read at the next try that is due.
    writeFileSync(path, good);
    utimesSync(path, mtime, mtime);
    expect((await scan([src], later.cache, undefined, { now: t0 + RETRY_FAILED_MS + minute })).cache.files[path].dbError).toEqual({ kind: "unreadable" });
    expect((await scan([src], later.cache, undefined, { quick: true, now: t0 + 2 * RETRY_FAILED_MS })).cache.files[path].dbError).toEqual({ kind: "unreadable" });
    const full = await scan([src], later.cache, undefined, { now: t0 + 2 * RETRY_FAILED_MS });
    expect(full.cache.files[path].dbError).toBeUndefined();
    expect(full.cache.merged().size).toBe(2);
    // Changed: read at once.
    broken();
    const again = await scan([src], new HistoryDb(), undefined, { now: t0 });
    writeFileSync(path, good);
    expect((await scan([src], again.cache, undefined, { now: t0 + minute })).cache.files[path].dbError).toBeUndefined();
  });

  it("a conversation still failing follows its file: a newer time is kept, and one back after deletion is no longer deleted", async () => {
    const d = tmp(), path = join(d, `${CASCADE}.db`);
    agyDb(d);
    const src: Source = { tool: "antigravity", dir: d, match: (n) => n.endsWith(".db") };
    const read = await scan([src], new HistoryDb(), undefined, { now: 1 });
    writeFileSync(path, Buffer.alloc(statSync(path).size));
    utimesSync(path, new Date(1_700_000_000_000), new Date(1_700_000_000_000));
    const failed = await scan([src], read.cache, undefined, { now: 2 });
    expect(failed.cache.files[path]).toMatchObject({ dbError: { kind: "unreadable" }, mtimeMs: 1_700_000_000_000 });
    utimesSync(path, new Date(1_700_000_100_000), new Date(1_700_000_100_000));
    const newer = await scan([src], failed.cache, undefined, { now: 3 });
    expect(newer.cache.files[path].mtimeMs).toBe(1_700_000_100_000);
    expect(newer.changed).toBe(false);
    newer.cache.set(path, { ...newer.cache.files[path], gone: true });
    const back = await scan([src], newer.cache, undefined, { now: 4 });
    expect(back.cache.files[path].gone).toBeUndefined();
    expect(back.cache.recordsIn(path)).toHaveLength(2);
  });

  it("counts are whole numbers: a negative or overflowing varint skips its step instead of recording it", () => {
    const d = tmp(), db = agyDb(d, CASCADE, PROJ, true);
    const minusOne = [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01];
    const ins = db.prepare("insert into steps (idx, step_type, metadata) values (?, 15, ?)");
    const at = { made: 1792000020, done: 1792000021 };
    ins.run(7, agyStep({ ...at, usage: [...num(1, 1318), 2 << 3, ...minusOne, ...num(3, 5)] }));
    ins.run(8, agyStep({ ...at, usage: stats({ input: 2 ** 60, output: 5 }) }));
    ins.run(9, agyStep({ ...at, usage: [...num(1, 1318), 3 << 3, ...Array(12).fill(0x80), 0x01] }));
    // A field the reader does not use may hold anything; the step still counts.
    ins.run(10, blob([...agyStep({ ...at, usage: stats({ input: 4, output: 6 }) })], [...varint(30 * 8), ...minusOne]));
    db.close();
    const { records, rows, skipped } = readDb("antigravity", join(d, `${CASCADE}.db`));
    expect([rows, skipped]).toEqual([11, 5]);
    expect(records.map((r) => [r.key, r.input, r.output])).toEqual([
      [`antigravity:${CASCADE}:1`, 1200, 300], [`antigravity:${CASCADE}:3`, 50, 20], [`antigravity:${CASCADE}:10`, 4, 6],
    ]);
  });

  it("reads rows one at a time, so a conversation's prompt blobs are never all in memory together", () => {
    const d = tmp();
    agyDb(d);
    const db = new DatabaseSync(join(d, `${CASCADE}.db`), { readOnly: true });
    const prepare = db.prepare.bind(db);
    (db as { prepare: (sql: string) => StatementSync }).prepare = (sql) => Object.assign(prepare(sql), { all: () => { throw new Error(`every row at once: ${sql}`); } });
    try {
      expect(readAntigravity(db, join(d, `${CASCADE}.db`)).records).toHaveLength(2);
    } finally { db.close(); }
  });

  it("only the newest conversations judge the reader: one old unreadable database among many does not mark it broken", () => {
    const entry = (mtimeMs: number, lines: number, dbError?: FileEntry["dbError"]): FileEntry => ({ tool: "antigravity", size: 1, mtimeMs, ino: 1, offset: 0, prefixHash: "", skipped: 0, lines, ...(dbError ? { dbError } : {}) });
    const cache = (files: Record<string, FileEntry>) => ({ files });
    expect(readHealth(cache({ "/c/new.db": entry(3, WINDOW_LINES), "/c/old.db": entry(1, 0, { kind: "unreadable" }) })).antigravity!.changed).toBeNull();
    expect(readHealth(cache({ "/c/new.db": entry(3, 0, { kind: "unreadable" }), "/c/old.db": entry(1, WINDOW_LINES) })).antigravity!.changed).toEqual({ kind: "unreadable" });
    expect(readHealth(cache({ "/c/a.db": entry(3, 40), "/c/b.db": entry(2, 40, { kind: "schema", missing: "table steps" }), "/c/old.db": entry(1, WINDOW_LINES) })).antigravity!.changed).toEqual({ kind: "schema", missing: "table steps" });
  });
});
