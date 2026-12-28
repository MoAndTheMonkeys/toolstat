// Searching a folder or drive for history: files are recognised by their lines and grouped under the folder to read.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { discover, kindOf } from "../src/main/discover";
import { agyDb, CASCADE } from "./agy-db";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "toolstat-disc-")); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const put = (path: string, text: string) => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, text + "\n"); };

const claude = JSON.stringify({ type: "assistant", requestId: "r", message: { id: "m", model: "claude-opus-5-5", usage: { input_tokens: 1, output_tokens: 2 } } });
const codex = JSON.stringify({ type: "session_meta", payload: { id: "s" } });
const muse = JSON.stringify({ payload_type: "runtime.session.metadata", payload: { kind: "metadata" } });
const grok = JSON.stringify({ method: "_x.ai/session/update", params: {} });
const kimi = JSON.stringify({ type: "profile.bind", modelAlias: "kimi-code/k3" });
const pi = [JSON.stringify({ type: "session", version: 3, id: "s", timestamp: "2026-12-08T09:00:00.000Z", cwd: "C:\\" }), JSON.stringify({ type: "message", message: { role: "assistant", usage: { input: 10, output: 2 } } })].join("\n");
const other = JSON.stringify({ event: "reply", usage: { prompt_tokens: 10, completion_tokens: 2 } });

describe("recognising a history file", () => {
  it("by its lines, not its name alone", () => {
    expect(kindOf("a.jsonl", claude)).toBe("claude");
    expect(kindOf("rollout-2026.jsonl", codex)).toBe("codex");
    expect(kindOf("session.jsonl", muse)).toBe("muse");
    expect(kindOf("updates.jsonl", grok)).toBe("grok");
    expect(kindOf("wire.jsonl", kimi)).toBe("kimi");
    expect(kindOf("x.jsonl", pi)).toBe("pi");
    expect(kindOf("x.jsonl", other)).toBe("unknown");
    for (const head of ["\uFEFF" + pi, pi.replace('"type":"session"', '"type" : "session"')]) expect(kindOf("x.jsonl", head)).toBe("pi");
    expect(kindOf("x.jsonl", JSON.stringify({ type: "session", id: "s", timestamp: "2025-11-01T10:00:00.000Z", cwd: "C:\\" }))).toBe("pi");
    const pasted = JSON.stringify({ type: "user", isSidechain: false, sessionId: "s", message: { content: "x".repeat(300_000) } });
    expect(kindOf("s.jsonl", pasted.slice(0, 256 * 1024))).toBe("claude");
    expect(kindOf("history.jsonl", JSON.stringify({ display: "a prompt" }))).toBeNull();
    expect(kindOf("notes.txt", claude)).toBeNull();
  });
});

describe("searching a folder", () => {
  it("finds Codex and Kimi under a shared sessions folder even when Pi is found first", async () => {
    const root = tmp(), dir = join(root, "sessions");
    put(join(dir, "2026-12-08T09-00-00-000Z_a1b2c3d4.jsonl"), pi);
    put(join(dir, "2026", "rollout-a.jsonl"), codex);
    put(join(dir, "other", "wire.jsonl"), kimi);
    expect((await discover(root)).found.map((f) => [f.kind, f.files]).sort()).toEqual([["codex", 1], ["kimi", 1], ["pi", 1]]);
  });
  it("finds each tool's history folder, including a second Claude Code home, and skips heavy folders", async () => {
    const home = tmp();
    put(join(home, ".claude", "projects", "F--app", "s1.jsonl"), claude);
    put(join(home, ".claude", "projects", "F--app", "s2.jsonl"), claude);
    put(join(home, ".claude", "history.jsonl"), JSON.stringify({ display: "prompt" }));
    put(join(home, ".claude-second", "projects", "E--", "s3", "subagents", "a.jsonl"), claude);
    put(join(home, ".codex", "sessions", "2026", "10", "25", "rollout-x.jsonl"), codex);
    put(join(home, ".local", "share", "muse", "sessions", "abc", "session.jsonl"), muse);
    put(join(home, ".grok", "sessions", "F%3A%5C", "01a", "updates.jsonl"), grok);
    put(join(home, ".kimi-code", "sessions", "wd_a", "session_x", "agents", "main", "wire.jsonl"), kimi);
    put(join(home, ".pi", "agent", "sessions", "--C--", "1.jsonl"), pi);
    put(join(home, ".other", "logs", "1.jsonl"), other);
    put(join(home, "code", "node_modules", "pkg", ".claude", "projects", "p", "s.jsonl"), claude);
    const r = await discover(home);
    expect(r.complete).toBe(true);
    expect(r.found.map((f) => [f.path.slice(home.length + 1), f.kind, f.files]).sort()).toEqual([
      [join(".claude-second", "projects"), "claude", 1],
      [join(".claude", "projects"), "claude", 2],
      [join(".codex", "sessions"), "codex", 1],
      [join(".grok", "sessions"), "grok", 1],
      [join(".kimi-code", "sessions"), "kimi", 1],
      [join(".local", "share", "muse", "sessions"), "muse", 1],
      [join(".other", "logs"), null, 1],
      [join(".pi", "agent", "sessions"), "pi", 1],
    ]);
  });

  it("finds usage after many files without any, and lists two tools sharing a folder separately", async () => {
    const home = tmp();
    const p = join(home, ".claude", "projects", "F--app");
    for (let i = 0; i < 9; i++) put(join(p, `prompt-${i}.jsonl`), JSON.stringify({ type: "user", message: { content: "hi" } }));
    put(join(p, "z-session.jsonl"), claude);
    const mixed = join(home, "logs", "sessions");
    put(join(mixed, "a", "1.jsonl"), other);
    put(join(mixed, "b", "2.jsonl"), claude);
    put(join(mixed, "c", "rollout-1.jsonl"), codex);
    const r = await discover(home);
    const got = r.found.map((f) => [f.path.slice(home.length + 1), f.kind, f.files]);
    expect(got).toHaveLength(4);
    expect(got).toEqual(expect.arrayContaining([
      [join(".claude", "projects"), "claude", 1],
      [join("logs", "sessions", "b"), "claude", 1],
      [join("logs", "sessions"), "codex", 1],
      [join("logs", "sessions"), null, 1],
    ]));
  });

  it("lists Pi sessions kept under a folder already found for Claude Code as Pi's", async () => {
    const home = tmp(), data = join(home, "data");
    put(join(data, "s.jsonl"), claude);
    put(join(data, "sessions", "--C--", "2026-12-08T09-00-00-000Z_a1b2c3d4.jsonl"), pi);
    const r = await discover(home);
    expect(r.found.map((f) => [f.path.slice(home.length + 1), f.kind, f.files])).toEqual(expect.arrayContaining([
      ["data", "claude", 1],
      [join("data", "sessions"), "pi", 1],
    ]));
  });

  it("finds a folder of agy conversation databases by their tables, without reading their rows", async () => {
    const home = tmp(), conv = join(home, ".gemini", "antigravity-cli", "conversations"), other = join(home, "notes");
    mkdirSync(conv, { recursive: true });
    mkdirSync(other);
    agyDb(conv);
    agyDb(conv, "0f0e0d0c-0000-4000-8000-000000000002");
    // Databases named like a conversation, of another app: one whose rows quote agy's schema, past its first page.
    const db = new DatabaseSync(join(other, `${CASCADE}.db`));
    db.exec("create table notes (id integer primary key, body text)");
    db.prepare("insert into notes (body) values (?)").run("CREATE TABLE trajectory_metadata_blob (id text); CREATE TABLE gen_metadata (idx integer)");
    db.close();
    const quoted = new DatabaseSync(join(other, "0f0e0d0c-0000-4000-8000-000000000003.db"));
    quoted.exec("create table notes (id integer primary key, body text default 'trajectory_metadata_blob gen_metadata')");
    quoted.close();
    const r = await discover(home);
    expect(r.found.map((f) => [f.path, f.kind, f.files])).toEqual([[conv, "antigravity", 2]]);
  });

  it("knows agy's schema as agy declares it, with its names in backticks", () => {
    const page = "SQLite format 3\0" + "CREATE TABLE `trajectory_metadata_blob` (`id` text) CREATE TABLE `gen_metadata` (`idx` integer)";
    expect(kindOf(`${CASCADE}.db`, page)).toBe("antigravity");
    expect(kindOf(`${CASCADE}.db`, "SQLite format 3\0CREATE TABLE `gen_metadata` (`idx` integer)")).toBeNull();
  });

  it("stops at its bound and says the search is incomplete", async () => {
    const home = tmp();
    for (let i = 0; i < 5; i++) mkdirSync(join(home, `d${i}`));
    const r = await discover(home, { maxFolders: 2 });
    expect(r.complete).toBe(false);
    expect(r.folders).toBe(2);
  });
});
