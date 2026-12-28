import { existsSync, mkdtempSync, statSync, utimesSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { HistoryDb, keyId } from "../src/main/history/db";
import { scan, type Source } from "../src/main/history/scan";
import { readDb } from "../src/main/history/sqlite";
import { seenIn } from "../src/shared/dashdata";
import { buildColors } from "../src/renderer/src/ui";
import type { UsageRecord } from "../src/shared/types";

let dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "toolstat-sql-")); dirs.push(d); return d; };
afterEach(async () => { for (const d of dirs) await rm(d, { recursive: true, force: true, maxRetries: 5 }); dirs = []; });

function opencodeDb(dir: string) {
  const db = new DatabaseSync(join(dir, "opencode.db"));
  db.exec("pragma journal_mode=wal; create table session_v2 (id text primary key, directory text, title text); create table session_message (id text primary key, session_id text, type text, seq integer, time_created integer, time_updated integer, data text); create table credential (id text, token text);");
  db.prepare("insert into session_v2 values (?, ?, ?)").run("s1", "F:\\Code\\app", "secret title");
  db.prepare("insert into credential values (?, ?)").run("c", "key-that-is-never-read");
  const msg = db.prepare("insert into session_message values (?, ?, ?, 0, ?, ?, ?)");
  msg.run("m1", "s1", "assistant", 1792000000000, 1792000000000, JSON.stringify({ time: { created: 1792000000500 }, model: { id: "example/model-a", providerID: "openrouter" }, content: "private reply", tokens: { input: 900, output: 120, reasoning: 30, cache: { read: 48000, write: 0 } } }));
  msg.run("m2", "s1", "user", 1792000000000, 1792000000000, JSON.stringify({ content: "private prompt" }));
  msg.run("m3", "s1", "compaction", 1792000001000, 1792000001000, JSON.stringify({ model: { id: "made-up-local:8b" }, tokens: { input: 5, output: 7, reasoning: 0, cache: { read: 0, write: 0 } } }));
  msg.run("m4", "s1", "assistant", 1792000002000, 1792000002000, JSON.stringify({ model: { id: "x" }, tokens: { output: 1 } }));
  msg.run("m6", "s1", "assistant", 1792000003000, 1792000003000, JSON.stringify({ model: { id: "o-think" }, tokens: { input: 0, output: 0, reasoning: 50, cache: { read: 0, write: 0 } } }));
  return db;
}

function hermesDb(dir: string) {
  const db = new DatabaseSync(join(dir, "state.db"));
  db.exec("pragma journal_mode=wal; create table sessions (id text primary key, cwd text, system_prompt text); create table session_model_usage (session_id text, model text, billing_provider text, billing_base_url text, billing_mode text, task text, api_call_count integer, input_tokens integer, output_tokens integer, cache_read_tokens integer, cache_write_tokens integer, reasoning_tokens integer, first_seen real, last_seen real);");
  db.prepare("insert into sessions values (?, ?, ?)").run("h1", "C:\\work", "private");
  const u = db.prepare("insert into session_model_usage values (?, ?, ?, '', '', ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  u.run("h1", "claude-opus-5-5", "anthropic", "", 10, 700, 1000, 60000, 1200, 0, 1792000000.5, 1792000500.25);
  u.run("h1", "claude-opus-5-5", "anthropic", "title_generation", 1, 40, 5, 0, 0, 0, 1792000000.5, 1792000010);
  return db;
}

describe("SQLite history (OpenCode and Hermes Agent)", () => {
  it("leaves closed databases without new log or shared memory files", () => {
    const dir = tmp();
    opencodeDb(dir).close();
    hermesDb(dir).close();
    for (const [tool, file] of [["opencode", "opencode.db"], ["hermes", "state.db"]] as const) {
      const path = join(dir, file);
      const beside = () => ["-wal", "-shm"].filter((s) => existsSync(path + s));
      expect(beside()).toEqual([]);
      expect(readDb(tool, path).records.length).toBeGreaterThan(0);
      expect(beside()).toEqual([]);
    }
  });

  it("OpenCode: one record per assistant or compaction row, input kept as reported, reasoning added to output", () => {
    const d = tmp(); opencodeDb(d).close();
    const { records, skipped } = readDb("opencode", join(d, "opencode.db"));
    expect(skipped).toBe(1);
    expect(records.map((r) => [r.key, r.ts, r.model, r.project, r.input, r.cacheRead, r.cacheWrite, r.output])).toEqual([
      ["opencode:m1", 1792000000500, "example/model-a", "F:\\Code\\app", 900, 48000, 0, 150],
      ["opencode:m3", 1792000001000, "made-up-local:8b", "F:\\Code\\app", 5, 0, 0, 7],
      ["opencode:m6", 1792000003000, "o-think", "F:\\Code\\app", 0, 0, 0, 50],
    ]);
    expect(JSON.stringify(records)).not.toMatch(/private|secret|sk-should/);
  });

  it("skips an out-of-range integer without losing other OpenCode replies", () => {
    const dir = tmp(), db = opencodeDb(dir);
    db.exec("update session_message set data = json_set(data, '$.tokens.output', 1152921504606846976) where id = 'm3'");
    db.close();
    const { records, skipped } = readDb("opencode", join(dir, "opencode.db"));
    expect(records.map((r) => r.key)).toEqual(["opencode:m1", "opencode:m6"]);
    expect(skipped).toBe(2);
  });

  it("skips a Hermes time that overflows when converted to milliseconds", () => {
    const dir = tmp(), db = hermesDb(dir);
    db.exec("update session_model_usage set last_seen = 1000000000000000 where task = ''");
    db.close();
    const { records, skipped } = readDb("hermes", join(dir, "state.db"));
    expect(records.map((r) => r.input)).toEqual([40]);
    expect(skipped).toBe(1);
  });

  it("skips a broken OpenCode message and keeps reading the others", () => {
    const dir = tmp(), db = opencodeDb(dir);
    db.exec("update session_message set data = '{' where id = 'm3'");
    db.close();
    const { records, skipped, rows } = readDb("opencode", join(dir, "opencode.db"));
    expect(records.map((r) => r.key)).toEqual(["opencode:m1", "opencode:m6"]);
    expect([skipped, rows]).toEqual([2, 4]);
  });

  it("Hermes: one record per session, model and task, at its last call, output as reported", () => {
    const d = tmp(); hermesDb(d).close();
    const { records } = readDb("hermes", join(d, "state.db"));
    expect(records.map((r) => [r.ts, r.model, r.project, r.input, r.cacheRead, r.cacheWrite, r.output])).toEqual([
      [1792000500250, "claude-opus-5-5", "C:\\work", 700, 60000, 1200, 1000],
      [1792000010000, "claude-opus-5-5", "C:\\work", 40, 0, 0, 5],
    ]);
    expect(new Set(records.map((r) => r.key)).size).toBe(2);
  });

  it("does not freeze on an exclusive lock and reads the new figures after it clears", async () => {
    const dir = tmp(), writer = opencodeDb(dir), db = new HistoryDb();
    const src: Source = { tool: "opencode", dir, match: () => true, db: "opencode.db" };
    try {
      writer.exec("pragma journal_mode=delete");
      await scan([src], db);
      writer.exec("begin exclusive; update session_message set data = json_set(data, '$.tokens.input', 99) where id = 'm1'");
      const start = performance.now();
      const blocked = await scan([src], db, undefined, { now: 0 });
      expect(performance.now() - start).toBeLessThan(1000);
      expect(blocked.errors).toEqual(["OpenCode database: locked by another program"]);
      expect(db.merged().get(keyId("opencode:m1"))?.input).toBe(900);
      writer.exec("commit");
      await scan([src], db, undefined, { now: 700_000 });
      expect(db.merged().get(keyId("opencode:m1"))?.input).toBe(99);
    } finally { writer.close(); db.close(); }
  });

  it("a scan reads the database once, and reads it again when a row lands in its write-ahead log", async () => {
    const d = tmp();
    const db = opencodeDb(d);
    const src: Source = { tool: "opencode", dir: d, match: () => true, db: "opencode.db" };
    const first = await scan([src], new HistoryDb());
    expect(Object.keys(first.cache.files)).toEqual([join(d, "opencode.db")]);
    expect(first.cache.merged().size).toBe(3);
    const again = await scan([src], first.cache);
    expect(again.changed).toBe(false);
    db.prepare("insert into session_message values ('m5', 's1', 'assistant', 0, 1792000009000, 1792000009000, ?)").run(JSON.stringify({ model: { id: "example/model-a" }, tokens: { input: 1, output: 2, reasoning: 0, cache: { read: 0, write: 0 } } }));
    const live = await scan([src], again.cache, undefined, { quick: true, paths: [{ path: join(d, "opencode.db"), tool: "opencode" }] });
    expect(live.changed).toBe(true);
    expect(live.cache.merged().size).toBe(4);
    db.close();
  });

  it("a full read catches a change that kept the database's size and time, and an unchanged database reports no change", async () => {
    const d = tmp();
    opencodeDb(d).close();
    const src: Source = { tool: "opencode", dir: d, match: () => true, db: "opencode.db" };
    const path = join(d, "opencode.db");
    const when = 1792000000;
    utimesSync(path, when, when);
    const first = await scan([src], new HistoryDb());
    expect(first.cache.files[path].mtimeMs).toBe(when * 1000);
    expect((await scan([src], first.cache)).changed).toBe(false);
    const size = statSync(path).size;
    const db = new DatabaseSync(path);
    db.prepare("update session_message set data = json_set(data, '$.tokens.input', 99) where id = 'm1'").run();
    db.close();
    utimesSync(path, when, when);
    expect([statSync(path).size, statSync(path).mtimeMs, existsSync(`${path}-wal`)]).toEqual([size, when * 1000, false]);
    const full = await scan([src], first.cache);
    expect(full.changed).toBe(true);
    expect(full.cache.merged().get(keyId("opencode:m1"))?.input).toBe(99);
  });
});

describe("colours of models a harness runs", () => {
  const colour = (model: string, ...tools: UsageRecord["tool"][]) => buildColors(seenIn()(tools.map((t) => rec(t, model))).models, {}, "dark")("model", model);
  const rec = (tool: UsageRecord["tool"], model: string): UsageRecord => ({ ts: 0, tool, model, project: null, input: 1, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: 1 });
  it("a Claude model keeps its Claude shade whichever tool's record comes first", () => {
    const a = colour("claude-opus-5-5", "hermes", "claude");
    const b = colour("claude-opus-5-5", "claude", "hermes");
    const only = colour("claude-opus-5-5", "opencode");
    expect(a).toBe(b);
    expect(only).toBe(b);
  });
  it("a model two tools ran gets one colour whatever the order", () => {
    const x = colour("gpt-5", "grok", "codex");
    const y = colour("gpt-5", "codex", "grok");
    const u = colour("mystery-1", "kimi", "grok");
    const v = colour("mystery-1", "grok", "kimi");
    expect(x).toBe(y);
    expect(u).toBe(v);
  });
});
