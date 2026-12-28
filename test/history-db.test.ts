// The history store on disk: the one import of the JSON cache, its fallbacks, and a store that will not open.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ToolId, UsageRecord } from "../src/shared/types";
import { HistoryDb, keyId, OLD_JSON, openHistory } from "../src/main/history/db";
import type { KeyedRecord } from "../src/main/history/parse";
import { READER_VERSION, type FileEntry } from "../src/main/history/scan";

let dirs: string[] = [];
const open: HistoryDb[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "toolstat-db-")); dirs.push(d); return d; };
afterEach(() => { vi.restoreAllMocks(); for (const d of open.splice(0)) try { d.close(); } catch { /* closed by the test */ } for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs = []; });

const rec = (key: string, tool: ToolId, o: Partial<KeyedRecord> = {}): KeyedRecord => ({ key, ts: 1_792_000_000_000, tool, model: "m", project: "/p", input: 1, cacheRead: 2, cacheWrite: null, cacheWrite1h: 0, output: 5, ...o });
const entry = (tool: ToolId, records: KeyedRecord[], o: Partial<FileEntry> = {}) => ({ tool, size: 9, mtimeMs: 1, ino: 1, offset: 9, prefixHash: "x", skipped: 0, lines: 1, records, ...o });
/** A cache as 0.5.93 saved it: repeated copies, a deleted file, a late Codex turn, fallback counts, a Muse subagent. */
const saved = () => ({
  version: READER_VERSION,
  files: {
    "/c/projects/-p/a.jsonl": entry("claude", [rec("claude:1", "claude", { output: 1 }), rec("claude:1", "claude", { output: 9, project: "/p/sub" }), rec("claude:1", "claude", { output: 9, project: "/a" }), rec("claude:2", "claude")]),
    "/c/projects/-p/gone.jsonl": entry("claude", [rec("claude:1", "claude", { output: 99 }), rec("claude:3", "claude", { input: 700 })], { gone: true }),
    "/x/rollout-1.jsonl": entry("codex", [rec("codex-tc:old", "codex"), rec("codex:r", "codex", { turnId: "t", inputUnsplit: true })], { codex: { turns: { t: { model: "late", cwd: "/x/w" } }, lastModel: null, lastCwd: null, sessionCwd: "/x", sessionId: "s", rootId: "s", hasUsageRecords: true, lastCumulative: null, fallbackSeq: 0 } }),
    [join("/m", "s", "session.jsonl")]: entry("muse", [], { muse: { workspace: "/work", model: null } }),
    [join("/m", "s", "subagent", "k", "session.jsonl")]: entry("muse", [rec("muse:1", "muse", { project: null })], { muse: { workspace: null, model: null } }),
  } as Record<string, ReturnType<typeof entry>>,
});
const start = (dir: string) => { const log: string[] = [], db = openHistory(dir, { write: (_l, event) => { log.push(event); } }); open.push(db); return { db, log }; };
const shown = (db: HistoryDb) => Object.fromEntries([...db.merged()].map(([k, r]) => [k, [r.output, r.input, r.model, r.project]]));
const SHOWN = {
  [keyId("claude:1")]: [9, 1, "m", "/a"], [keyId("claude:2")]: [5, 1, "m", "/p"], [keyId("claude:3")]: [5, 700, "m", "/p"],
  [keyId("codex:r")]: [5, 1, "late", "/x"], [keyId("muse:1")]: [5, 1, "m", "/work"],
};
const withJson = (text = JSON.stringify(saved())) => { const d = tmp(); writeFileSync(join(d, "history-cache.json"), text); return d; };

describe("the first start after the JSON cache", () => {
  it("imports it once, deleted files' usage included, and keeps the JSON under another name", () => {
    const d = withJson(), a = start(d);
    expect(shown(a.db)).toEqual(SHOWN);
    expect([a.db.count, a.db.files["/c/projects/-p/gone.jsonl"].gone, a.log]).toEqual([5, true, ["history-imported"]]);
    expect(readdirSync(d).filter((f) => !/-(wal|shm)$/.test(f)).sort()).toEqual([OLD_JSON, "history.db"].sort());
    a.db.close();
    const b = start(d);
    expect([shown(b.db), b.db.count, b.log]).toEqual([SHOWN, 5, []]);
    expect(JSON.parse(readFileSync(join(d, OLD_JSON), "utf8"))).toEqual(saved());
  });

  it("an import that gives another history is not used: this run works from the JSON in memory, and the next start tries again", () => {
    const d = withJson(), merged = HistoryDb.prototype.merged;
    vi.spyOn(HistoryDb.prototype, "merged").mockImplementationOnce(function (this: HistoryDb) { const m = merged.call(this); m.delete(keyId("claude:3")); return m; });
    const a = start(d);
    expect(a.log).toEqual(["history-in-memory", "history-imported"]);
    expect([shown(a.db), a.db.path]).toEqual([SHOWN, ":memory:"]);
    expect(readdirSync(d)).toEqual(["history-cache.json"]);
    expect(shown(start(d).db)).toEqual(SHOWN);
  });

  it("an import cut short leaves the JSON, and the next start begins again", () => {
    const d = withJson(), half = new HistoryDb(join(d, "history-import-999999999-1.db"));
    half.put("/c/projects/-p/a.jsonl", entry("claude", []), [rec("claude:1", "claude")]);
    half.save(); half.close();
    expect(shown(start(d).db)).toEqual(SHOWN);
    expect(readdirSync(d).filter((f) => f.startsWith("history-import"))).toEqual([]);
  });

  it("an import another running program is making is neither removed nor used", () => {
    const d = withJson(), theirs = `history-import-${process.ppid}-1.db`;
    writeFileSync(join(d, theirs), "half made");
    expect(shown(start(d).db)).toEqual(SHOWN);
    expect(readFileSync(join(d, theirs), "utf8")).toBe("half made");
  });

  it("a JSON file that can't be read for a moment is no damage: no store is made, and the next start imports it", () => {
    const d = withJson(), json = join(d, "history-cache.json");
    renameSync(json, join(d, "aside"));
    mkdirSync(json); // reading it fails with EISDIR, as a lock does with EBUSY
    const a = start(d);
    expect([a.db.path, a.log]).toEqual([":memory:", ["history-in-memory"]]);
    expect(readdirSync(d).sort()).toEqual(["aside", "history-cache.json"]);
    rmSync(json, { recursive: true });
    renameSync(join(d, "aside"), json);
    expect(shown(start(d).db)).toEqual(SHOWN);
  });

  it("a log left behind by a store that is gone does not replay over the import", () => {
    const d = withJson(), other = tmp(), db = new HistoryDb(join(other, "history.db")); open.push(db);
    db.put("/c/x.jsonl", entry("claude", []), [rec("claude:x", "claude")]);
    db.save();
    for (const side of ["-wal", "-shm"]) copyFileSync(join(other, `history.db${side}`), join(d, `history.db${side}`));
    const a = start(d);
    expect([shown(a.db), a.db.path]).toEqual([SHOWN, join(d, "history.db")]);
  });

  it("a stop between the two renames is finished at the next start", () => {
    const d = withJson(), a = start(d);
    a.db.close();
    renameSync(join(d, OLD_JSON), join(d, "history-cache.json"));
    expect(shown(start(d).db)).toEqual(SHOWN);
    expect([existsSync(join(d, OLD_JSON)), existsSync(join(d, "history-cache.json"))]).toEqual([true, false]);
  });

  it("an older reader's cache keeps its usage and reads every file still on disk again", () => {
    const { db } = start(withJson(JSON.stringify({ ...saved(), version: READER_VERSION - 1 })));
    expect(shown(db)).toEqual(SHOWN);
    expect(Object.values(db.files).map((e) => [!!e.gone, e.size])).toEqual([[false, -1], [true, 9], [false, -1], [false, -1], [false, -1]]);
  });

  it("a JSON file that cannot be parsed is kept and the store starts empty", () => {
    const d = withJson('{"version":16,"fil'), a = start(d);
    expect([a.db.count, a.log]).toEqual([0, ["history-json-damaged"]]);
    expect(readFileSync(join(d, OLD_JSON), "utf8")).toBe('{"version":16,"fil');
  });
});

describe("a store that will not open", () => {
  it("is set aside, rebuilt from the kept JSON, and logged", () => {
    const d = withJson();
    start(d).db.close();
    writeFileSync(join(d, "history.db"), "not a database, however long this text is");
    const b = start(d);
    expect(b.log).toEqual(["history-store-set-aside", "history-imported", "history-carried-over"]);
    expect(shown(b.db)).toEqual(SHOWN);
    expect(readdirSync(d).some((f) => /^history-damaged-\d+\.db$/.test(f))).toBe(true);
  });

  /** A store holding a deleted file's usage that the JSON never had, closed. */
  const used = (n: number) => {
    const d = withJson(), a = start(d);
    a.db.put("/c/projects/-p/later.jsonl", entry("claude", [], { gone: true }), Array.from({ length: n }, (_, i) => rec(`claude:late${i}`, "claude", { model: "late-model" })));
    a.db.change(); a.db.save(); a.db.close();
    return d;
  };

  it("keeps reading after a downgrade without rewriting a newer store", () => {
    const d = used(3), path = join(d, "history.db"), sql = new DatabaseSync(path);
    sql.exec("update meta set v = v + 1 where k = 'reader'; alter table rec add column extra int");
    sql.close();
    const { db } = start(d);
    expect(db.count).toBe(8);
    db.put("/c/new.jsonl", entry("claude", []), [rec("claude:new", "claude")]);
    db.change();
    db.save();
    expect(db.count).toBe(9);
    db.close();
    const newer = new DatabaseSync(path, { readOnly: true });
    try {
      expect(newer.prepare("select v from meta where k = 'reader'").get()!.v).toBe(String(READER_VERSION + 1));
      expect(newer.prepare("select v from meta where k = 'count'").get()!.v).toBe("8");
    } finally { newer.close(); }
  });

  it("damage inside it is found at start, and what can still be read of it is carried over", () => {
    const d = used(3000), f = join(d, "history.db"), bytes = readFileSync(f);
    bytes.fill(0xff, 200_000, 212_000);
    writeFileSync(f, bytes);
    const b = start(d), late = [...b.db.merged().values()].filter((r) => r.model === "late-model").length;
    expect(b.log).toEqual(["history-store-set-aside", "history-imported", "history-carried-over"]);
    expect(late).toBeGreaterThan(2500);
    expect(shown(b.db)).toMatchObject(SHOWN);
    expect(b.db.count).toBe(b.db.merged().size);
    expect(b.db.files["/c/projects/-p/later.jsonl"].gone).toBe(true);
    b.db.close();
    expect(start(d).log).toEqual([]);
  });

  it("damage that harms no record loses none, and files still on disk are read again", () => {
    const d = used(3), sql = new DatabaseSync(join(d, "history.db"));
    sql.exec("delete from meta"); sql.close();
    const b = { db: openHistory(d) }; open.push(b.db); // no log given
    expect(shown(b.db)).toEqual({ ...SHOWN, ...Object.fromEntries([0, 1, 2].map((i) => [keyId(`claude:late${i}`), [5, 1, "late-model", "/p"]])) });
    expect(b.db.files["/c/projects/-p/a.jsonl"].size).toBe(-1);
  });

  it("a record whose model or project name is lost does not replace the copy in the JSON", () => {
    const d = used(3), sql = new DatabaseSync(join(d, "history.db"));
    sql.exec("delete from meta; delete from name where s in ('/work', '/p', 'late')"); sql.close();
    expect(shown(start(d).db)).toMatchObject(SHOWN);
  });

  it("a rollout archived since the JSON was written counts once, by its usage records", () => {
    const codex = (hasUsageRecords: boolean) => ({ codex: { turns: {}, hasUsageRecords } }) as unknown as Partial<FileEntry>;
    const d = withJson(JSON.stringify({ version: READER_VERSION, files: { "/x/sessions/rollout-1.jsonl": entry("codex", [rec("codex-tc:1", "codex"), rec("codex-tc:2", "codex")], { gone: true, ...codex(false) }) } }));
    const a = start(d).db;
    a.drop("/x/sessions/rollout-1.jsonl");
    a.put("/x/archived_sessions/rollout-1.jsonl", entry("codex", [], { gone: true, ...codex(true) }), [rec("codex:1", "codex"), rec("codex:2", "codex")]);
    a.change(); a.save(); a.close();
    renameSync(join(d, "history.db"), join(d, "history-damaged-1.db"));
    expect([...start(d).db.merged().keys()].sort()).toEqual([keyId("codex:1"), keyId("codex:2")].sort());
  });

  it("a stop between setting aside a store's log and the store puts the log back", () => {
    const d = tmp(), other = tmp(), db = new HistoryDb(join(other, "history.db")); open.push(db);
    db.put("/c/x.jsonl", entry("claude", [], { gone: true }), [rec("claude:x", "claude")]);
    db.finish();
    db.put("/c/y.jsonl", entry("claude", [], { gone: true }), [rec("claude:y", "claude")]);
    db.change(); db.save();
    copyFileSync(join(other, "history.db"), join(d, "history.db"));
    copyFileSync(join(other, "history.db-wal"), join(d, "history-damaged-5.db-wal"));
    expect(start(d).db.count).toBe(2);
  });

  it("an empty file is damage, not an empty history", () => {
    const d = withJson();
    start(d).db.close();
    writeFileSync(join(d, "history.db"), "");
    const b = start(d);
    expect([shown(b.db), b.log[0]]).toEqual([SHOWN, "history-store-set-aside"]);
  });

  it("a store that can't be opened for another reason stays where it is, and the next start uses it", () => {
    const d = used(3), wal = join(d, "history.db-wal"), before = readFileSync(join(d, "history.db"));
    mkdirSync(wal); // "unable to open database file", as on a full disk
    const files = readdirSync(d).sort(), b = start(d);
    expect([b.db.path, b.log[0]]).toEqual([":memory:", "history-in-memory"]);
    expect(shown(b.db)).toMatchObject(SHOWN);
    expect(readdirSync(d).sort()).toEqual(files);
    expect(readFileSync(join(d, "history.db")).equals(before)).toBe(true);
    rmSync(wal, { recursive: true });
    const c = start(d);
    expect([c.db.count, c.log]).toEqual([8, []]);
  });

  it("a store in use elsewhere is shown from memory with all it holds", () => {
    const d = used(3), open = vi.spyOn(HistoryDb.prototype as unknown as { load(): void }, "load").mockImplementationOnce(() => { throw Object.assign(new Error("database is locked"), { errcode: 5 }); });
    const b = start(d);
    expect(open).toHaveBeenCalled();
    expect([b.db.path, b.db.count, b.log[0]]).toEqual([":memory:", 8, "history-in-memory"]);
  });

  it("a set-aside store that can't be read yet is not given up: no store is made until it can", () => {
    const d = used(3), aside = join(d, "history-damaged-1.db");
    renameSync(join(d, "history.db"), aside);
    mkdirSync(`${aside}-wal`);
    expect(start(d).db.path).toBe(":memory:");
    expect(existsSync(join(d, "history.db"))).toBe(false);
    rmSync(`${aside}-wal`, { recursive: true });
    expect(start(d).db.count).toBe(8);
  });
});

it("two histories that differ only in the order they were stored compare equal at a real history's size", () => {
  const files = Object.fromEntries(Array.from({ length: 60 }, (_, f) => [`/c/${f}.jsonl`, entry("claude", Array.from({ length: 200 }, (_, i) => rec(`claude:${(f * 7919 + i * 104_729) % 12_007}:${f}:${i}`, "claude", { ts: 1_792_000_000_000 + f * 1e9 + i * 1_234_567 })))]));
  const db = new HistoryDb(); open.push(db);
  expect(() => db.import({ version: READER_VERSION, files })).not.toThrow();
  expect(db.count).toBe(12_000);
});

describe("saving", () => {
  it("a crash loses only what was not saved: entries and records go back together", () => {
    const d = tmp(), a = start(d).db, path = "/c/a.jsonl";
    a.put(path, entry("claude", [], { offset: 1 }), [rec("claude:1", "claude")]);
    a.change(); a.save();
    a.put(path, entry("claude", [], { offset: 2 }), [rec("claude:2", "claude", { ts: 5, model: "new" })], true);
    a.change();
    expect([a.count, a.earliest.claude]).toEqual([2, 5]);
    a.revert();
    expect([a.count, a.earliest.claude, a.files[path].offset, a.merged().size]).toEqual([1, 1_792_000_000_000, 1, 1]);
    a.put(path, entry("claude", [], { offset: 2 }), [rec("claude:2", "claude", { model: "new" })], true);
    expect(a.change().added.map(([, r]) => r.model)).toEqual(["new"]);
  });

  it("the earliest response follows a removal, and every field survives a round trip", () => {
    const db = new HistoryDb(); open.push(db);
    const full: UsageRecord = { ts: 3.5, tool: "codex", model: "x", project: null, input: 0, cacheRead: null, cacheWrite: 4, cacheWrite1h: 3, output: 2 ** 40, inputUnsplit: true };
    db.put("/x/a", entry("codex", []), [{ key: "a", ...full }, rec("b", "codex", { ts: 9 })]);
    expect(db.change().added.map(([, r]) => r)).toEqual([full, expect.objectContaining({ ts: 9 })]);
    expect(db.earliest.codex).toBe(3.5);
    db.put("/x/a", entry("codex", []), [rec("b", "codex", { ts: 9 })]);
    expect(db.change()).toEqual({ added: [], changed: [], removed: [keyId("a")] });
    expect([db.earliest.codex, db.count]).toEqual([9, 1]);
  });
});
