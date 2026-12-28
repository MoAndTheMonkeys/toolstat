// Pi tokens from its session files. Line shapes follow Pi 1.10 files; every value is made up.
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { newCounters, noteUnknown, parsePiLine, preferCopy } from "../src/main/history/parse";
import { HistoryDb } from "../src/main/history/db";
import { scan } from "../src/main/history/scan";
import { sourcesFor } from "../src/main/history/service";
import { historyDirs } from "../src/main/tools";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "toolstat-pi-")); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const header = (cwd: string, parent?: string, at = "2026-12-08T09:00:00.000Z") => JSON.stringify({ type: "session", version: 3, id: "a1b2c3d4", timestamp: at, cwd, ...(parent ? { parentSession: parent } : {}) });
type Tokens = { input: number; output: number; cacheRead: number; cacheWrite: number; reasoning?: number };
const usage = (u: Tokens) => ({ ...u, totalTokens: u.input + u.output + u.cacheRead + u.cacheWrite, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } });
const reply = (id: string, at: string, u: Tokens, responseId: string | null = `gen-${id}`, model = "example/model-a", responseModel?: string) =>
  JSON.stringify({
    type: "message", id, parentId: "p", timestamp: at,
    message: {
      role: "assistant", content: [{ type: "text", text: "a reply" }], api: "openai-completions", provider: "openrouter", model, ...(responseModel ? { responseModel } : {}),
      usage: usage(u),
      stopReason: responseId ? "toolUse" : "error", ...(responseId ? { responseId } : { errorMessage: "the call failed" }), timestamp: Date.parse(at) - 900,
    },
  });
const toolResult = (id: string, at: string, u: Tokens) =>
  JSON.stringify({ type: "message", id, parentId: "p", timestamp: at, message: { role: "toolResult", toolCallId: "call_1", toolName: "a_tool", usage: usage(u), isError: false, timestamp: Date.parse(at) } });
const user = JSON.stringify({ type: "message", id: "u1", parentId: null, timestamp: "2026-12-08T09:00:10.000Z", message: { role: "user", content: [{ type: "text", text: "a prompt" }], timestamp: 1 } });

describe("Pi history lines", () => {
  it("keeps Pi's four categories as they are: input is net of cache, output holds reasoning", () => {
    const s = { project: null as string | null }, c = newCounters();
    expect(parsePiLine(header("C:\\Users\\me\\app"), s, c)).toBeNull();
    const r = parsePiLine(reply("r1", "2026-12-08T09:00:15.000Z", { input: 1100, output: 400, cacheRead: 31500, cacheWrite: 100, reasoning: 380 }), s, c);
    expect(r).toEqual({ key: "pi:gen-r1", ts: Date.parse("2026-12-08T09:00:15.000Z"), tool: "pi", model: "example/model-a", project: "C:\\Users\\me\\app", input: 1100, cacheRead: 31500, cacheWrite: 100, cacheWrite1h: 0, output: 400 });
    expect(r!.input + r!.cacheRead! + r!.cacheWrite! + r!.output).toBe(1100 + 400 + 31500 + 100);
    expect(c).toEqual(newCounters());
  });

  it("a failed call with only zeros is no usage, and other lines are not usage", () => {
    const s = {}, c = newCounters();
    expect(parsePiLine(reply("e1", "2026-12-08T09:40:00.000Z", { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, null), s, c)).toBeNull();
    expect(parsePiLine(user, s, c)).toBeNull();
    expect(parsePiLine(JSON.stringify({ type: "session_info", id: "i", name: "a session" }), s, c)).toBeNull();
    expect(c).toEqual(newCounters());
  });

  it("a half-written line is malformed and a reply without usage is incomplete, never zero", () => {
    const s = {}, c = newCounters();
    const line = reply("x1", "2026-12-08T09:40:00.000Z", { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 });
    expect(parsePiLine(line.slice(0, 120), s, c)).toBeNull();
    expect(parsePiLine(line.replace('"usage":', '"usage_v2":'), s, c)).toBeNull();
    expect(c).toMatchObject({ malformed: 1, incomplete: 1 });
  });

  it("counts usage wherever Pi's own accounting does: tool results, usage entries, compactions and branch summaries", () => {
    const s = { project: "F:\\Code\\app" as string | null }, c = newCounters();
    const at = "2026-12-08T09:06:00.000Z", ts = Date.parse(at), u = { input: 2100, output: 5, cacheRead: 0, cacheWrite: 0 };
    const lines = [
      toolResult("tr1", at, u),
      JSON.stringify({ type: "usage", id: "c1", parentId: "p", timestamp: at, kind: "cache_warm", provider: "anthropic", model: "claude-fable-5-2", usage: usage({ input: 3, output: 1, cacheRead: 9000, cacheWrite: 0 }) }),
      JSON.stringify({ type: "compaction", id: "k1", parentId: "p", timestamp: at, summary: "s", firstKeptEntryId: "x", tokensBefore: 1, usage: usage({ input: 40, output: 7, cacheRead: 0, cacheWrite: 0 }) }),
      JSON.stringify({ type: "branch_summary", id: "b1", parentId: "p", timestamp: at, fromId: "x", summary: "s", usage: usage({ input: 20, output: 2, cacheRead: 0, cacheWrite: 0 }) }),
    ];
    expect(lines.map((l) => parsePiLine(l, s, c))).toEqual([
      { key: `pi:tr1:${ts}`, ts, tool: "pi", model: "unknown", project: "F:\\Code\\app", input: 2100, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: 5 },
      { key: `pi:c1:${ts}`, ts, tool: "pi", model: "claude-fable-5-2", project: "F:\\Code\\app", input: 3, cacheRead: 9000, cacheWrite: 0, cacheWrite1h: 0, output: 1 },
      { key: `pi:k1:${ts}`, ts, tool: "pi", model: "unknown", project: "F:\\Code\\app", input: 40, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: 7 },
      { key: `pi:b1:${ts}`, ts, tool: "pi", model: "unknown", project: "F:\\Code\\app", input: 20, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: 2 },
    ]);
    expect(c).toEqual(newCounters());
  });

  it("a tool result, compaction or branch summary without usage is no usage, and none is a format change", () => {
    const s = {}, c = newCounters(), at = "2026-12-08T09:06:00.000Z";
    const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    for (const line of [
      JSON.stringify({ type: "message", id: "t0", parentId: "p", timestamp: at, message: { role: "toolResult", toolCallId: "c", toolName: "read", content: [], isError: false, timestamp: 1 } }),
      toolResult("t1", at, zero),
      JSON.stringify({ type: "usage", id: "u0", parentId: "p", timestamp: at, kind: "cache_warm", provider: "p", model: "m", usage: usage(zero) }),
      JSON.stringify({ type: "compaction", id: "k0", parentId: "p", timestamp: at, summary: "s", firstKeptEntryId: "x", tokensBefore: 1, usage: usage(zero) }),
      JSON.stringify({ type: "branch_summary", id: "b0", parentId: "p", timestamp: at, fromId: "x", summary: "s", usage: usage(zero) }),
    ]) {
      expect(parsePiLine(line, s, c)).toBeNull();
      noteUnknown("pi", line, c);
    }
    expect(c).toEqual(newCounters());
  });

  it("names the model that answered, not the alias asked for", () => {
    const r = parsePiLine(reply("m1", "2026-12-08T09:40:00.000Z", { input: 5, output: 1, cacheRead: 0, cacheWrite: 0 }, "gen-m1", "~example/model-latest", "example/model-b"), {}, newCounters());
    expect(r?.model).toBe("example/model-b");
  });

  it("keeps a 1-hour cache write inside the cache writes, as Pi records it", () => {
    const line = reply("h1", "2026-12-08T09:40:00.000Z", { input: 5, output: 1, cacheRead: 0, cacheWrite: 300 }).replace('"cacheWrite":300', '"cacheWrite":300,"cacheWrite1h":200');
    const r = parsePiLine(line, {}, newCounters())!;
    expect([r.input + r.cacheRead! + r.cacheWrite! + r.output, r.cacheWrite1h]).toEqual([306, 200]);
  });

  it("a reply without a response id is keyed by its entry and time", () => {
    const r = parsePiLine(reply("ab12cd34", "2026-12-08T09:40:00.000Z", { input: 5, output: 1, cacheRead: 0, cacheWrite: 0 }, null), {}, newCounters());
    expect(r?.key).toBe(`pi:ab12cd34:${Date.parse("2026-12-08T09:40:00.000Z")}`);
    expect(r?.project).toBeNull();
  });
});

describe("Pi folders", () => {
  it("a forked session's copies count once, each response under its session's working folder", async () => {
    const root = join(tmp(), "sessions"), a = join(root, "--F--Code-app--"), b = join(root, "--F--Code-app-sub--");
    mkdirSync(a, { recursive: true });
    mkdirSync(b, { recursive: true });
    const first = reply("e1", "2026-12-08T09:00:15.000Z", { input: 10, output: 2, cacheRead: 300, cacheWrite: 0 });
    const second = reply("e2", "2026-12-08T09:01:00.000Z", { input: 20, output: 3, cacheRead: 310, cacheWrite: 0 });
    writeFileSync(join(a, "2026-12-08T09-00-00-000Z_s1.jsonl"), [header("F:\\Code\\app"), user, first, second].join("\n") + "\n");
    writeFileSync(join(a, "2026-12-08T09-20-00-000Z_s2.jsonl"), [header("F:\\Code\\app", "s1.jsonl"), user, first, second, reply("e3", "2026-12-08T10:00:00.000Z", { input: 30, output: 4, cacheRead: 0, cacheWrite: 0 })].join("\n") + "\n");
    writeFileSync(join(b, "2026-12-08T11-00-00-000Z_s3.jsonl"), [header("F:/Code/app/sub"), reply("e4", "2026-12-08T11:00:05.000Z", { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 })].join("\n") + "\n");
    const { cache } = await scan(sourcesFor([{ path: root, kind: "pi", enabled: true }]), new HistoryDb());
    const recs = [...cache.merged().values()].map((r) => [r.project, r.input, r.cacheRead, r.output]).sort();
    expect(recs).toEqual([["F:\\Code\\app", 10, 300, 2], ["F:\\Code\\app", 20, 310, 3], ["F:\\Code\\app", 30, 0, 4], ["F:\\Code\\app\\sub", 1, 0, 1]]);
  });

  it("a response copied into a fork in another folder keeps its own session's folder, whichever file is read first", async () => {
    const root = join(tmp(), "sessions"), a = join(root, "--F--Code-app-deep-sub--"), b = join(root, "--F--Code--");
    mkdirSync(a, { recursive: true });
    mkdirSync(b, { recursive: true });
    const first = reply("e1", "2026-12-08T09:00:15.000Z", { input: 10, output: 2, cacheRead: 300, cacheWrite: 0 });
    const tool = toolResult("t1", "2026-12-08T09:00:20.000Z", { input: 2100, output: 5, cacheRead: 0, cacheWrite: 0 });
    const parent = join(a, "2026-12-08T09-00-00-000Z_s1.jsonl");
    writeFileSync(parent, [header("F:\\Code\\app\\deep\\sub"), user, first, tool].join("\n") + "\n");
    writeFileSync(join(b, "2026-12-08T09-20-00-000Z_s2.jsonl"), [header("F:\\Code", parent, "2026-12-08T09:20:00.000Z"), user, first, tool, reply("e3", "2026-12-08T10:00:00.000Z", { input: 30, output: 4, cacheRead: 0, cacheWrite: 0 })].join("\n") + "\n");
    // The newest file is read first.
    for (const newest of [a, b]) {
      for (const d of [a, b]) for (const f of readdirSync(d)) utimesSync(join(d, f), d === newest ? 1_792_000_100 : 1_792_000_000, d === newest ? 1_792_000_100 : 1_792_000_000);
      const { cache } = await scan(sourcesFor([{ path: root, kind: "pi", enabled: true }]), new HistoryDb());
      expect([...cache.merged().values()].map((r) => [r.project, r.input]).sort()).toEqual([["F:\\Code", 30], ["F:\\Code\\app\\deep\\sub", 10], ["F:\\Code\\app\\deep\\sub", 2100]]);
    }
  });

  it("an original response outranks a fork's copy in either order", () => {
    const copy = (project: string, copied?: true) => ({ key: "pi:gen-1", ts: 1, tool: "pi" as const, model: "m", project, input: 1, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: 9, ...(copied ? { copied } : {}) });
    const original = copy("F:\\Code\\app\\sub"), forked = copy("F:\\Code", true);
    expect(preferCopy(original, forked)).toBe(original);
    expect(preferCopy(forked, original)).toBe(original);
  });

  it("the working folder from the first line carries to replies appended later", async () => {
    const root = join(tmp(), "sessions"), file = join(root, "--F--Code-app--", "s.jsonl");
    mkdirSync(join(root, "--F--Code-app--"), { recursive: true });
    writeFileSync(file, header("F:\\Code\\app") + "\n");
    const sources = sourcesFor([{ path: root, kind: "pi", enabled: true }]);
    const one = await scan(sources, new HistoryDb());
    appendFileSync(file, reply("e1", "2026-12-08T09:00:15.000Z", { input: 10, output: 2, cacheRead: 0, cacheWrite: 0 }) + "\n");
    const two = await scan(sources, one.cache);
    expect([...two.cache.merged().values()].map((r) => r.project)).toEqual(["F:\\Code\\app"]);
  });
});

describe("where Pi keeps its sessions", () => {
  const saved = { dir: process.env.PI_CODING_AGENT_DIR, sessions: process.env.PI_CODING_AGENT_SESSION_DIR };
  afterEach(() => {
    for (const [k, v] of [["PI_CODING_AGENT_DIR", saved.dir], ["PI_CODING_AGENT_SESSION_DIR", saved.sessions]] as const) {
      if (v == null) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("~/.pi/agent/sessions, or the folders Pi's own variables name", () => {
    delete process.env.PI_CODING_AGENT_DIR;
    delete process.env.PI_CODING_AGENT_SESSION_DIR;
    expect(historyDirs("pi")).toEqual([join(homedir(), ".pi", "agent", "sessions")]);
    process.env.PI_CODING_AGENT_DIR = join(tmpdir(), "pi-agent");
    process.env.PI_CODING_AGENT_SESSION_DIR = join(tmpdir(), "pi-sessions");
    expect(historyDirs("pi")).toEqual([join(tmpdir(), "pi-sessions"), join(tmpdir(), "pi-agent", "sessions"), join(homedir(), ".pi", "agent", "sessions")]);
  });

  it("expands a leading ~ in Pi's variables to the home folder, as Pi does", () => {
    process.env.PI_CODING_AGENT_DIR = "~/pi-agent";
    process.env.PI_CODING_AGENT_SESSION_DIR = "~";
    expect(historyDirs("pi")).toEqual([homedir(), join(homedir(), "pi-agent", "sessions"), join(homedir(), ".pi", "agent", "sessions")]);
  });
});
