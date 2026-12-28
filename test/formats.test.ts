import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { readHealth } from "../src/main/history/health";
import { HistoryDb } from "../src/main/history/db";
import { fileFailure, scan, type Source } from "../src/main/history/scan";
import { DB_FILE, dbFailure } from "../src/main/history/sqlite";
import { hubReason, listHubAccounts } from "../src/main/limits/hub";
import { Log } from "../src/main/log";
import { DB_TOOLS, sourceHealth, type ToolId, type ToolLimitStatus } from "../src/shared/types";
import { SAMPLES } from "./samples";

let dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "toolstat-fmt-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }); dirs = []; });

/** Where each tool keeps one session's file, under its history folder. */
const LAYOUT: Record<ToolId, string> = {
  claude: "C--boats/s1.jsonl",
  codex: "2026/01/01/rollout-2026-01-01T00-00-00-s1.jsonl",
  muse: "2026/01/01/s1/session.jsonl",
  grok: "%2Fboats/s1/updates.jsonl",
  kimi: "wd_proj/session_s1/agents/main/wire.jsonl",
  opencode: "opencode.db",
  hermes: "state.db",
  pi: "--C--boats--/2026-01-01T00-00-00-000Z_s1.jsonl",
  antigravity: "c1.db",
};
const MATCH: Record<ToolId, (n: string) => boolean> = {
  claude: (n) => n.endsWith(".jsonl"), codex: (n) => n.startsWith("rollout-") && n.endsWith(".jsonl"), muse: (n) => n === "session.jsonl",
  grok: (n) => n === "updates.jsonl", kimi: (n) => n === "wire.jsonl", opencode: (n) => n === "opencode.db", hermes: (n) => n === "state.db",
  pi: (n) => n.endsWith(".jsonl"),
  antigravity: (n) => n.endsWith(".db"),
};
const isDb = (t: ToolId) => DB_TOOLS.has(t);

/** A history folder holding one session with `text`: JSON lines, or SQL that builds the database. */
function folder(tool: ToolId, text: string): { source: Source; file: string } {
  const dir = join(tmp(), tool), file = join(dir, LAYOUT[tool]);
  mkdirSync(dirname(file), { recursive: true });
  if (isDb(tool)) { const db = new DatabaseSync(file); try { db.exec(text); } finally { db.close(); } }
  else writeFileSync(file, text);
  return { source: { tool, dir, match: MATCH[tool], ...(DB_FILE[tool] ? { db: basename(file) } : {}) }, file };
}

async function read(tool: ToolId, text: string, prior: HistoryDb = new HistoryDb()) {
  const { source, file } = folder(tool, text);
  const res = await scan([source], prior);
  return { ...res, file, source, health: readHealth(res.cache)[tool]!, records: [...res.cache.merged().values()] };
}

const split = (rs: { input: number; cacheRead: number | null; cacheWrite: number | null; output: number }[]) =>
  ({ records: rs.length, input: rs.reduce((s, r) => s + r.input, 0), cacheRead: rs.reduce((s, r) => s + (r.cacheRead ?? 0), 0), cacheWrite: rs.reduce((s, r) => s + (r.cacheWrite ?? 0), 0), output: rs.reduce((s, r) => s + r.output, 0) });

// What this reader makes of each sample, worked out by hand from the figures in samples.ts.
const PINNED: Partial<Record<ToolId, ReturnType<typeof split>>> = {
  claude: { records: 10, input: 100, cacheRead: 30000, cacheWrite: 2000, output: 400 },
  codex: { records: 5, input: 2000, cacheRead: 3000, cacheWrite: 0, output: 250 },
  muse: { records: 6, input: 3000, cacheRead: 9000, cacheWrite: 0, output: 480 },
  grok: { records: 4, input: 800, cacheRead: 2800, cacheWrite: 0, output: 240 },
  kimi: { records: 5, input: 1500, cacheRead: 2500, cacheWrite: 0, output: 350 },
  hermes: { records: 2, input: 520, cacheRead: 2000, cacheWrite: 300, output: 105 },
  pi: { records: 7, input: 2800, cacheRead: 5600, cacheWrite: 0, output: 630 },
};

describe("invented format samples", () => {
  for (const s of SAMPLES) {
    it(`${s.tool} ${s.version}: reads unflagged with its pinned records`, async () => {
      const r = await read(s.tool, s.text);
      expect(r.errors).toEqual([]);
      expect(r.health.changed).toBeNull();
      expect(split(r.records)).toEqual(PINNED[s.tool]);
    });
  }
});

const sample = (tool: ToolId) => SAMPLES.find((s) => s.tool === tool)!.text;

describe("a changed format is flagged and earlier usage kept", () => {
  it("Codex: renamed usage events are named as unknown types", async () => {
    const renamed = sample("codex").replace(/"token_usage_record"/g, '"token_usage_v2"').replace(/"type":"token_count"/g, '"type":"token_tally"');
    const r = await read("codex", renamed);
    expect(r.records).toEqual([]);
    expect(r.health.changed).toEqual({ kind: "unknown", types: ["event_msg/token_tally", "token_usage_v2"] });
  });

  it("Codex: a file with recognised usage beside a renamed usage event is flagged", async () => {
    let n = 0;
    const mixed = sample("codex").replace(/"token_usage_record"/g, (m) => (n++ % 2 ? '"token_usage_v2"' : m));
    const r = await read("codex", mixed);
    expect(r.records.length).toBeGreaterThan(0);
    expect(r.health.changed).toEqual({ kind: "unknown", types: ["token_usage_v2"] });
  });

  it("Claude Code: a file with recognised usage beside a renamed usage event is flagged", async () => {
    let n = 0;
    const mixed = sample("claude").replace(/"type":"assistant"/g, (m) => (n++ % 2 ? '"type":"assistant_turn"' : m));
    const r = await read("claude", mixed);
    expect(r.records.length).toBeGreaterThan(0);
    expect(r.health.changed).toEqual({ kind: "unknown", types: ["assistant_turn"] });
  });

  it("Claude Code: a renamed usage field skips its lines past the share", async () => {
    const r = await read("claude", sample("claude").replace(/"usage":/g, '"usage_v2":'));
    expect(r.records).toEqual([]);
    expect(r.health.changed).toMatchObject({ kind: "skipped" });
  });

  it("OpenCode: a renamed table is a schema error, the usage last read stays, and no row value is kept", async () => {
    const dir = join(tmp(), "opencode"), file = join(dir, "opencode.db");
    mkdirSync(dir);
    const db = new DatabaseSync(file);
    db.exec("create table session_v2 (id text primary key, directory text, title text); create table session_message (id text primary key, session_id text, type text, seq integer, time_created integer, time_updated integer, data text);");
    db.prepare("insert into session_v2 values ('s1', '/home/u/app', 'private title')").run();
    db.prepare("insert into session_message values ('m1', 's1', 'assistant', 0, 1792000000000, 1792000000000, ?)").run(JSON.stringify({ time: { created: 1792000000500 }, model: { id: "example/model-a" }, content: "private reply", tokens: { input: 900, output: 120, reasoning: 30, cache: { read: 48000, write: 0 } } }));
    const source: Source = { tool: "opencode", dir, match: MATCH.opencode, db: "opencode.db" };
    const first = await scan([source], new HistoryDb());
    expect(readHealth(first.cache).opencode!.changed).toBeNull();
    db.exec("alter table session_message rename to message");
    db.close();
    const after = await scan([source], first.cache);
    expect(readHealth(after.cache).opencode!.changed).toEqual({ kind: "schema", missing: "table session_message" });
    expect(split([...after.cache.merged().values()])).toEqual(split([...first.cache.merged().values()]));
    expect(JSON.stringify(readHealth(after.cache))).not.toMatch(/private|900|home/);
  });

  it("A limits reply of an unknown shape is a format change with its tool version and field names", () => {
    const reading = { tool: "claude" as const, state: { kind: "unrecognised" as const, detail: "x" }, observedAt: 1, toolVersion: "2.2.0", fields: ["windows_v2"] };
    const limits = { claude: { tool: "claude", source: "claude", lastGood: null, lastAttempt: reading, checking: false, nextCheckAt: null, consecutiveFailures: 0 } as ToolLimitStatus };
    const h = sourceHealth({ health: {} } as never, { claude: { version: "2.1.322" } } as never, limits as never).find((s) => s.tool === "claude")!;
    expect(h.changed).toEqual({ kind: "limits", fields: ["windows_v2"] });
    expect(h.version).toBe("2.2.0");
  });
});

describe("a changed format, more cases", () => {
  const assistant = (i: number, type = "assistant", sep = ":") =>
    `{"type":"${type}","timestamp":"2026-10-18T09:00:00Z","requestId":"r${i}","message":{"id":"m${i}","model":"claude-opus-5-5","usage":{"input_tokens"${sep}${i + 1},"output_tokens":1}}}`;

  it("Claude Code: renamed usage events with a space before the colon are still named", async () => {
    const lines = [...Array.from({ length: 20 }, (_, i) => assistant(i)), ...Array.from({ length: 30 }, (_, i) => assistant(100 + i, "assistant_turn", " :"))];
    const r = await read("claude", lines.join("\n") + "\n");
    expect(r.records).toHaveLength(20);
    expect(r.health.changed).toEqual({ kind: "unknown", types: ["assistant_turn"] });
  });

  it("Claude Code: a version that isn't a version string is not kept", async () => {
    const line = (v: string) => assistant(1).replace('"type":"assistant"', `"type":"assistant","version":${JSON.stringify(v)}`);
    expect((await read("claude", line("2.1.322") + "\n")).health.version).toBe("2.1.322");
    expect((await read("claude", line("/Users/alice smith/x") + "\n")).health.version).toBeNull();
  });

  const opencode = (parent = "") => {
    const dir = join(tmp(), parent, "opencode"), file = join(dir, "opencode.db");
    mkdirSync(dir, { recursive: true });
    const db = new DatabaseSync(file);
    db.exec("create table session_v2 (id text primary key, directory text, title text); create table session_message (id text primary key, session_id text, type text, seq integer, time_created integer, time_updated integer, data text);");
    db.prepare("insert into session_v2 values ('s1', '/home/u/app', 'private title')").run();
    db.prepare("insert into session_message values ('m1', 's1', 'assistant', 0, 1792000000000, 1792000000000, ?)").run(JSON.stringify({ time: { created: 1792000000500 }, model: { id: "example/model-a" }, tokens: { input: 900, output: 120, reasoning: 30, cache: { read: 48000, write: 0 } } }));
    return { dir, file, db, source: { tool: "opencode", dir, match: MATCH.opencode, db: "opencode.db" } as Source };
  };

  it("OpenCode: a renamed column in a folder with spaces names the tool and the column, never the path", async () => {
    const { dir, db, source } = opencode("Alice Smith");
    const first = await scan([source], new HistoryDb());
    db.exec("alter table session_v2 rename column directory to folder");
    db.close();
    const after = await scan([source], first.cache);
    expect(after.errors).toEqual(["OpenCode database: missing column s.directory"]);
    expect(after.errors[0]).not.toContain(dir);
    expect(readHealth(after.cache).opencode!.changed).toEqual({ kind: "schema", missing: "column s.directory" });
  });

  const planted = [
    String.raw`C:\Users\Alice Smith\private.db`, String.raw`{"path":"\/private.db"}`, String.raw`\\server\Alice Smith\x`,
    String.raw`{"path":"C:\\Users\\Alice Smith\\x"}`, "https://example.com/search?q=/status", "/Users/alice smith/private.db",
  ];

  it("a history file that fails to read is named in fixed words from its code, never with the system's message", () => {
    const fail = (code: string | undefined, message: string) => Object.assign(new Error(message), code ? { code } : {});
    for (const m of planted) {
      for (const [code, words] of [["ENOENT", "gone"], ["EACCES", "permission denied"], ["EPERM", "permission denied"], ["EISDIR", "a folder, not a file"], ["EMFILE", "too many files open"], [undefined, "couldn't be read"]] as const) {
        expect(fileFailure(fail(code, m))).toBe(words);
      }
    }
  });

  it("a database that fails to read is named by a missing table or column, or in fixed words from its code", () => {
    const db = (errcode: number, message: string) => Object.assign(new Error(message), { code: "ERR_SQLITE_ERROR", errcode });
    expect(dbFailure(db(1, `no such column: s.directory in ${planted[0]}`))).toBe("missing column s.directory");
    expect(dbFailure(db(1, "no such table: session_message"))).toBe("missing table session_message");
    for (const m of planted) {
      expect(dbFailure(db(5, m))).toBe("locked by another program");
      expect(dbFailure(db(6, m))).toBe("locked by another program");
      expect(dbFailure(db(261, m))).toBe("locked by another program");
      expect(dbFailure(db(26, m))).toBe("not a database");
      expect(dbFailure(db(11, m))).toBe("not a database");
      expect(dbFailure(db(3, m))).toBe("permission denied");
      expect(dbFailure(db(14, m))).toBe("couldn't be read");
      expect(dbFailure(db(1, m))).toBe("couldn't be read");
      expect(dbFailure(new Error(m))).toBe("couldn't be read");
    }
  });

  it("copied log entries are time, level and event only", () => {
    const dir = tmp(), log = new Log(dir);
    log.write("warn", "history-read", { errors: planted });
    log.write("info", "page:slow", { detail: planted[5] });
    writeFileSync(log.file, readFileSync(log.file, "utf8") + "not json /Users/alice\n");
    const lines = log.entries(60);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z warn history-read$/);
    expect(lines[1]).toMatch(/^\S+ info page:slow$/);
  });

  it("the hub line names a fixed reason, never a raw error", async () => {
    const hub = { url: "http://127.0.0.1:1", key: "k" };
    expect(hubReason(new TypeError("Invalid URL: http://alice smith/private"))).toBe("The hub's account list couldn't be read.");
    const odd = await listHubAccounts(hub, async () => { throw Object.assign(new TypeError("fetch failed /Users/alice"), { cause: { code: "ECONNREFUSED /Users/alice" } }); }).catch((x) => x);
    expect(hubReason(odd)).toBe("Couldn't reach the hub.");
    const refused = await listHubAccounts(hub, async () => { throw Object.assign(new TypeError("x"), { cause: { code: "ECONNREFUSED" } }); }).catch((x) => x);
    expect(hubReason(refused)).toBe("Couldn't reach the hub (ECONNREFUSED).");
  });

  it("OpenCode: a database that stops reading for another reason is flagged and its usage kept", async () => {
    const { file, db, source } = opencode();
    db.close();
    const first = await scan([source], new HistoryDb());
    writeFileSync(file, "this is not a database ".repeat(200));
    const after = await scan([source], first.cache);
    expect(readHealth(after.cache).opencode!.changed).toEqual({ kind: "unreadable" });
    expect(split([...after.cache.merged().values()])).toEqual(split([...first.cache.merged().values()]));
    expect(after.errors).toEqual(["OpenCode database: not a database"]);
  });
});

describe("more edge cases", () => {
  const good = JSON.stringify({ type: "assistant", timestamp: "2026-10-18T09:00:00Z", message: { id: "good", model: "m", usage: { input_tokens: 1, output_tokens: 1 } } });
  const mixed = async (bad: string) => {
    const dir = tmp(), file = join(dir, "s.jsonl");
    writeFileSync(file, [good, ...Array(30).fill(bad)].join("\n") + "\n");
    const r = await scan([{ tool: "claude", dir, match: (n) => n.endsWith(".jsonl") }], new HistoryDb());
    return { kept: r.cache.merged().size, changed: readHealth(r.cache).claude?.changed };
  };

  it("a copied log entry keeps the app's own time even when the page sends an `at` field", () => {
    const log = new Log(tmp());
    log.write("error", "page:error", { message: "private prompt", at: "file:///C:/Users/Alice Smith/private-project/out/renderer/index.js:123" });
    expect(log.entries(60).join("\n")).not.toMatch(/Alice Smith|private/);
  });

  it("an escaped token key in a renamed event still warns", async () => {
    expect(await mixed(String.raw`{"type":"assistant_turn","message":{"usage":{"input_\u0074okens":1,"output_tokens":1}}}`)).toEqual({ kept: 1, changed: { kind: "unknown", types: ["assistant_turn"] } });
  });

  it("a renamed event called __proto__ still warns", async () => {
    expect((await mixed(JSON.stringify({ type: "__proto__", message: { usage: { input_tokens: 1, output_tokens: 1 } } }))).changed).toEqual({ kind: "unknown", types: ["__proto__"] });
  });
});
