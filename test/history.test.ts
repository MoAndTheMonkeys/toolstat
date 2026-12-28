import { execSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, type BigIntStats } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HistoryDb } from "../src/main/history/db";
import { longPath, normalizeProject, scan, skippedLines, type Source } from "../src/main/history/scan";
import { preferCopy } from "../src/main/history/parse";
import { readHealth } from "../src/main/history/health";
import { HistoryService } from "../src/main/history/service";
import { mergedRecords } from "./merged";

// Lets a test change what a file-id lookup (lstat with bigint) sees; every other call reaches the real disk.
const idLookup = vi.hoisted(() => ({ hook: null as ((path: string, st: BigIntStats) => BigIntStats) | null }));
vi.mock("node:fs", async (real) => {
  const fs = await real<typeof import("node:fs")>();
  const lstatSync = (path: string, opts?: { bigint?: boolean }) => {
    if (!opts?.bigint) return fs.lstatSync(path, opts);
    const st = fs.lstatSync(path, { bigint: true });
    return idLookup.hook ? idLookup.hook(path, st) : st;
  };
  return { ...fs, default: { ...fs, lstatSync }, lstatSync };
});
afterEach(() => { idLookup.hook = null; });

// Fixture lines have the shape of Claude Code 2.1.303 and Codex 0.163.0 records, with invented values.
// Expected totals are worked by hand in the comments.

const claudeAssistant = (o: {
  id: string; req: string; ts: string; model?: string; cwd?: string | null;
  input: number; out: number; cr: number; cw: number; cw1h?: number;
}) =>
  JSON.stringify({
    parentUuid: "p", isSidechain: false, type: "assistant", uuid: `u-${o.id}-${o.out}`, timestamp: o.ts,
    requestId: o.req, sessionId: "s1", version: "2.1.303", ...(o.cwd === null ? {} : { cwd: o.cwd ?? "/home/u/proj-a" }),
    message: {
      model: o.model ?? "claude-opus-5-5", id: o.id, type: "message", role: "assistant", content: [],
      usage: {
        input_tokens: o.input, cache_creation_input_tokens: o.cw, cache_read_input_tokens: o.cr, output_tokens: o.out,
        output_tokens_details: { thinking_tokens: 3 },
        cache_creation: { ephemeral_1h_input_tokens: o.cw1h ?? o.cw, ephemeral_5m_input_tokens: o.cw - (o.cw1h ?? o.cw) },
      },
    },
  });

const codexLine = (type: string, payload: object, ts = "2026-10-18T10:00:00.000Z") => JSON.stringify({ timestamp: ts, type, payload });
const cu = (input: number, cached: number, out: number, reasoning = 0, write?: number) => ({
  input_tokens: input, cached_input_tokens: cached, ...(write === undefined ? {} : { cache_write_input_tokens: write }),
  output_tokens: out, reasoning_output_tokens: reasoning, total_tokens: input + out,
});

let dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "toolstat-hist-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs = []; });

const sourcesFor = (root: string): Source[] => [
  { tool: "claude", dir: join(root, "claude"), match: (n) => n.endsWith(".jsonl") },
  { tool: "codex", dir: join(root, "codex"), match: (n) => n.startsWith("rollout-") && n.endsWith(".jsonl") },
];

describe("Claude reader", () => {
  it("keeps one copy per response, with the complete output count", async () => {
    const root = tmp();
    mkdirSync(join(root, "claude/-home-u-proj-a/sess/subagents"), { recursive: true });
    writeFileSync(join(root, "claude/-home-u-proj-a/sess.jsonl"), [
      JSON.stringify({ type: "user", message: { role: "user", content: "hi" }, timestamp: "2026-10-18T09:00:00Z" }),
      // Two copies of one response: the first holds a partial output count (8), the second the full one (1500).
      claudeAssistant({ id: "msg_1", req: "req_1", ts: "2026-10-18T09:00:01Z", input: 2, out: 8, cr: 1000, cw: 200, cw1h: 150 }),
      claudeAssistant({ id: "msg_1", req: "req_1", ts: "2026-10-18T09:00:02Z", input: 2, out: 1500, cr: 1000, cw: 200, cw1h: 150 }),
      // Local command output: no model call, not usage.
      JSON.stringify({ type: "assistant", timestamp: "2026-10-18T09:01:00Z", message: { model: "<synthetic>", id: "x", usage: { input_tokens: 0, output_tokens: 0 } } }),
      // A line cut off while being written.
      '{"type":"assistant","message":{"usage":{"input_tok',
      claudeAssistant({ id: "msg_2", req: "req_2", ts: "2026-10-18T09:05:00Z", input: 10, out: 50, cr: 0, cw: 0, cwd: null }),
    ].join("\n") + "\n");
    // A subagent transcript is separate usage.
    writeFileSync(join(root, "claude/-home-u-proj-a/sess/subagents/agent-1.jsonl"),
      claudeAssistant({ id: "msg_3", req: "req_3", ts: "2026-10-18T09:06:00Z", model: "claude-sonnet-5-5", input: 5, out: 7, cr: 300, cw: 40, cw1h: 0 }) + "\n");

    const res = await scan(sourcesFor(root), new HistoryDb());
    const recs = mergedRecords(res.cache);
    expect(recs).toHaveLength(3);
    const first = recs.find((r) => r.ts === Date.parse("2026-10-18T09:00:01Z") || r.ts === Date.parse("2026-10-18T09:00:02Z"))!;
    expect(first).toMatchObject({ tool: "claude", model: "claude-opus-5-5", project: "/home/u/proj-a", input: 2, cacheRead: 1000, cacheWrite: 200, cacheWrite1h: 150, output: 1500 });
    expect(recs.find((r) => r.input === 10)!.project).toBeNull();
    expect(recs.find((r) => r.model === "claude-sonnet-5-5")).toMatchObject({ cacheWrite: 40, cacheWrite1h: 0 });
    // Total tokens: (2+1000+200+1500) + (10+50) + (5+300+40+7) = 2702 + 60 + 352 = 3114
    const total = recs.reduce((s, r) => s + r.input + (r.cacheRead ?? 0) + (r.cacheWrite ?? 0) + r.output, 0);
    expect(total).toBe(3114);
    expect(skippedLines(res.cache)).toBe(1);
  });
});

describe("Codex reader", () => {
  it("maps cached input and reasoning so nothing is counted twice", async () => {
    const root = tmp();
    mkdirSync(join(root, "codex/2026/10/18"), { recursive: true });
    writeFileSync(join(root, "codex/2026/10/18/rollout-a.jsonl"), [
      codexLine("session_meta", { id: "sess-a", cwd: "/home/u/proj-b", cli_version: "0.163.0" }),
      codexLine("turn_context", { turn_id: "t1", model: "gpt-6.1-sol", cwd: "/home/u/proj-b" }),
      codexLine("token_usage_record", { turn_id: "t1", response_id: "resp_1", usage: cu(20000, 6000, 14, 0, 0) }),
      codexLine("event_msg", { type: "token_count", info: { total_token_usage: cu(20000, 6000, 14), last_token_usage: cu(20000, 6000, 14) } }),
      codexLine("turn_context", { turn_id: "t2", model: "codex-auto-review", cwd: "/home/u/proj-c" }),
      codexLine("token_usage_record", { turn_id: "t2", response_id: "resp_2", usage: cu(1000, 0, 300, 120) }),
      // A record for an earlier turn after a later turn_context still takes its own turn's model.
      codexLine("token_usage_record", { turn_id: "t1", response_id: "resp_3", usage: cu(500, 400, 20, 5, 0) }),
    ].join("\n") + "\n");

    const recs = mergedRecords((await scan(sourcesFor(root), new HistoryDb())).cache);
    expect(recs).toHaveLength(3);
    const r1 = recs.find((r) => r.output === 14)!;
    // input 20000 includes 6000 cached: uncached input 14000.
    expect(r1).toMatchObject({ tool: "codex", model: "gpt-6.1-sol", project: "/home/u/proj-b", input: 14000, cacheRead: 6000, cacheWrite: 0, output: 14 });
    // No cache_write field in this record: not reported, not zero. Output 300 already includes reasoning 120.
    expect(recs.find((r) => r.output === 300)).toMatchObject({ model: "codex-auto-review", project: "/home/u/proj-c", input: 1000, cacheRead: 0, cacheWrite: null, output: 300 });
    expect(recs.find((r) => r.output === 20)).toMatchObject({ model: "gpt-6.1-sol", project: "/home/u/proj-b", input: 100, cacheRead: 400 });
    // Totals equal the tool's own total_tokens: 20014 + 1300 + 520 = 21834
    expect(recs.reduce((s, r) => s + r.input + (r.cacheRead ?? 0) + (r.cacheWrite ?? 0) + r.output, 0)).toBe(21834);
  });

  it("falls back to token_count events in older rollouts, skipping repeated reports", async () => {
    const root = tmp();
    mkdirSync(join(root, "codex/2026/09/01"), { recursive: true });
    writeFileSync(join(root, "codex/2026/09/01/rollout-old.jsonl"), [
      codexLine("session_meta", { id: "sess-old", cwd: "/home/u/old" }),
      codexLine("turn_context", { turn_id: "t1", model: "gpt-6-astra", cwd: "/home/u/old" }),
      codexLine("event_msg", { type: "token_count", info: { total_token_usage: cu(100, 0, 10), last_token_usage: cu(100, 0, 10) } }),
      codexLine("event_msg", { type: "token_count", info: { total_token_usage: cu(100, 0, 10), last_token_usage: cu(100, 0, 10) } }),
      codexLine("event_msg", { type: "token_count", info: null }),
      codexLine("event_msg", { type: "token_count", info: { total_token_usage: cu(300, 50, 30), last_token_usage: cu(200, 50, 20) } }),
    ].join("\n") + "\n");
    const recs = mergedRecords((await scan(sourcesFor(root), new HistoryDb())).cache);
    expect(recs).toHaveLength(2);
    // 110 + 220 = 330, the final cumulative total.
    expect(recs.reduce((s, r) => s + r.input + (r.cacheRead ?? 0) + (r.cacheWrite ?? 0) + r.output, 0)).toBe(330);
    expect(recs.every((r) => r.model === "gpt-6-astra" && r.cacheWrite === null)).toBe(true);
  });

  it("keeps valid counts until a usable Codex usage record replaces them", async () => {
    const root = tmp(), path = join(root, "codex/rollout-counts.jsonl"), db = new HistoryDb();
    mkdirSync(dirname(path));
    const count = (last: object) => codexLine("event_msg", { type: "token_count", info: { total_token_usage: cu(100, 0, 10), last_token_usage: last } });
    writeFileSync(path, count({}) + "\n" + count(cu(100, 0, 10)) + "\n");
    await scan(sourcesFor(root), db);
    expect(mergedRecords(db)).toMatchObject([{ input: 100, output: 10 }]);
    appendFileSync(path, codexLine("token_usage_record", { usage: {} }) + "\n");
    await scan(sourcesFor(root), db);
    expect(mergedRecords(db)).toMatchObject([{ input: 100, output: 10 }]);
    expect(skippedLines(db)).toBe(2);
    appendFileSync(path, codexLine("token_usage_record", { usage: cu(100, 50, 10) }) + "\n");
    await scan(sourcesFor(root), db);
    expect(mergedRecords(db)).toMatchObject([{ input: 50, cacheRead: 50, output: 10 }]);
    db.close();
  });

  describe("forked sessions", () => {
    const at = (m: number) => `2026-10-18T10:${String(m).padStart(2, "0")}:00.000Z`;
    const tc = (total: number, last: number, m: number, out = 0) => codexLine("event_msg", { type: "token_count", info: { total_token_usage: cu(total, 0, 0), last_token_usage: cu(last - out, 0, out) } }, at(m));
    const meta = (id: string, m: number | null, from?: string) => {
      const line = JSON.parse(codexLine("session_meta", { session_id: "root", id, cwd: "/home/u/f", ...(from ? { forked_from_id: from } : {}) }, at(m ?? 0)));
      if (m == null) delete line.timestamp;
      return JSON.stringify(line);
    };
    const read = async (files: Record<string, string[]>) => {
      const root = tmp();
      for (const [path, lines] of Object.entries(files)) {
        mkdirSync(dirname(join(root, "codex", path)), { recursive: true });
        writeFileSync(join(root, "codex", path), lines.join("\n") + "\n");
      }
      const recs = mergedRecords((await scan(sourcesFor(root), new HistoryDb())).cache);
      return { responses: recs.length, tokens: recs.reduce((t, r) => t + r.input + r.output, 0) };
    };

    it("count the parent's copied turns once, whichever copy of the fork is read", async () => {
      const fork = [meta("child", 5, "root"), tc(100, 100, 5), tc(300, 200, 5), tc(700, 400, 7)];
      expect(await read({
        "a/rollout-root.jsonl": [meta("root", 0), tc(100, 100, 1), tc(300, 200, 2)],
        "a/rollout-child.jsonl": fork,
        "b/rollout-child.jsonl": [fork[0], meta("root", 5), ...fork.slice(1)],
      })).toEqual({ responses: 3, tokens: 700 });
    });

    it("keeps the original day and project when a later fork replays a count", async () => {
      const root = tmp(), dir = join(root, "codex"), db = new HistoryDb();
      mkdirSync(dir);
      const parent = join(dir, "rollout-root.jsonl"), child = join(dir, "rollout-child.jsonl");
      writeFileSync(child, [meta("child", 5, "root"), tc(100, 100, 5)].join("\n") + "\n");
      await scan(sourcesFor(root), db);
      db.change();
      const yesterday = "2026-10-17T23:55:00Z";
      writeFileSync(parent, [meta("root", 0), codexLine("turn_context", { model: "original", cwd: "/work/books" }), tc(100, 100, 1).replace(at(1), yesterday)].join("\n") + "\n");
      utimesSync(parent, 1700000000, 1700000000);
      await scan(sourcesFor(root), db);
      const original = { ts: Date.parse(yesterday), model: "original", project: "/work/books" };
      expect(db.change().changed.map(([, r]) => r)).toMatchObject([original]);
      expect(mergedRecords((await scan(sourcesFor(root), new HistoryDb())).cache)).toMatchObject([original]);
      db.close();
    });

    it("keep a fork's own turn that reaches the same running total as its parent's", async () => {
      expect(await read({
        "rollout-root.jsonl": [meta("root", 0), tc(100, 100, 1), tc(300, 200, 3)],
        "rollout-child.jsonl": [meta("child", 2, "root"), tc(100, 100, 2), tc(300, 200, 4, 50)],
      })).toEqual({ responses: 3, tokens: 500 });
    });

    it("keep the copied turns of a fork whose parent file is gone, or whose header has no time", async () => {
      expect(await read({ "rollout-child.jsonl": [meta("child", 5, "root"), tc(100, 100, 5), tc(300, 200, 5), tc(700, 400, 7)] }))
        .toEqual({ responses: 3, tokens: 700 });
      expect(await read({
        "rollout-root.jsonl": [meta("root", 0), tc(100, 100, 1), tc(300, 200, 2)],
        "rollout-child.jsonl": [meta("child", null, "root"), tc(100, 100, 5), tc(300, 200, 5), tc(700, 400, 7)],
      })).toEqual({ responses: 3, tokens: 700 });
    });

    it("keep a usage record's own identity when it has no response id", async () => {
      const rec = (ordinal: number, input: number) => JSON.stringify({ timestamp: at(ordinal), ordinal, type: "token_usage_record", payload: { usage: cu(input, 0, 10) } });
      expect(await read({
        "rollout-root.jsonl": [meta("root", 0), rec(1, 100), rec(2, 200)],
        "rollout-child.jsonl": [meta("child", 3, "root"), meta("root", 3), rec(1, 100)],
      })).toEqual({ responses: 2, tokens: 320 });
    });

    it("count a copied turn once whether or not a copy reports its cached tokens", async () => {
      const turn = (cached: boolean) => codexLine("event_msg", { type: "token_count", info: { total_token_usage: cu(110, 0, 10), last_token_usage: { input_tokens: 100, ...(cached ? { cached_input_tokens: 0 } : {}), output_tokens: 10, total_tokens: 110 } } }, at(1));
      expect(await read({ "a/rollout-x.jsonl": [meta("root", 0), turn(true)], "b/rollout-x.jsonl": [meta("root", 0), turn(false)] }))
        .toEqual({ responses: 1, tokens: 110 });
    });

    it("count a fork of a fork once", async () => {
      expect(await read({
        "rollout-root.jsonl": [meta("root", 0), tc(100, 100, 1)],
        "rollout-child.jsonl": [meta("child", 2, "root"), meta("root", 2), tc(100, 100, 2), tc(300, 200, 3)],
        "rollout-grand.jsonl": [meta("grand", 4, "child"), meta("child", 4, "root"), meta("root", 4), tc(100, 100, 4), tc(300, 200, 4), tc(700, 400, 5)],
      })).toEqual({ responses: 3, tokens: 700 });
    });
  });
});

describe("Incremental reads", () => {
  it("reads appended lines once, waits for a line to be complete, and keeps the usage of deleted files", async () => {
    const root = tmp();
    mkdirSync(join(root, "claude/p"), { recursive: true });
    const f = join(root, "claude/p/s.jsonl");
    writeFileSync(f, claudeAssistant({ id: "m1", req: "r1", ts: "2026-10-18T09:00:00Z", input: 1, out: 1, cr: 0, cw: 0 }) + "\n");
    let res = await scan(sourcesFor(root), new HistoryDb());
    expect(mergedRecords(res.cache)).toHaveLength(1);

    const second = claudeAssistant({ id: "m2", req: "r2", ts: "2026-10-18T09:01:00Z", input: 2, out: 2, cr: 0, cw: 0 });
    appendFileSync(f, second.slice(0, 40)); // still being written
    res = await scan(sourcesFor(root), res.cache);
    expect(mergedRecords(res.cache)).toHaveLength(1);
    expect(skippedLines(res.cache)).toBe(0);

    appendFileSync(f, second.slice(40) + "\n");
    res = await scan(sourcesFor(root), res.cache);
    const recs = mergedRecords(res.cache);
    expect(recs).toHaveLength(2);
    expect(recs.map((r) => r.input)).toEqual([1, 2]);

    // Unchanged files are not re-read.
    const again = await scan(sourcesFor(root), res.cache);
    expect(again.changed).toBe(false);

    // A tool deleting its own log (Claude Code's cleanupPeriodDays) does not erase usage already read.
    rmSync(f);
    res = await scan(sourcesFor(root), res.cache);
    expect(res.changed).toBe(true);
    expect(mergedRecords(res.cache)).toHaveLength(2);
    expect((await scan(sourcesFor(root), res.cache)).changed).toBe(false);

    // It survives a new reader version too.
    res.cache.outdate();
    res = await scan(sourcesFor(root), res.cache);
    expect(mergedRecords(res.cache)).toHaveLength(2);

    // A file back at that path is read from the start.
    writeFileSync(f, claudeAssistant({ id: "m3", req: "r3", ts: "2026-10-18T09:02:00Z", input: 3, out: 3, cr: 0, cw: 0 }) + "\n");
    res = await scan(sourcesFor(root), res.cache);
    expect(mergedRecords(res.cache).map((r) => r.input)).toEqual([3]);

    // A folder the user no longer allows takes its usage with it.
    res = await scan([], res.cache);
    expect(mergedRecords(res.cache)).toHaveLength(0);
  });

  it("treats missing history folders as no history", async () => {
    const res = await scan(sourcesFor(tmp()), new HistoryDb());
    expect(mergedRecords(res.cache)).toEqual([]);
    expect(res.errors).toEqual([]);
  });
});

describe("Rewritten files", () => {
  it("rereads a same-size replacement when only the file's change time moved", async ({ skip }) => {
    const root = tmp(), dir = join(root, "claude"), file = join(dir, "s.jsonl"), db = new HistoryDb();
    mkdirSync(dir);
    const write = (input: number) => {
      writeFileSync(file, claudeAssistant({ id: "r", req: "a", ts: "2026-10-18T09:00:00Z", input, out: 2, cr: 0, cw: 0 }) + "\n");
      utimesSync(file, 1792000000, 1792000000);
      return statSync(file);
    };
    try {
      const before = write(1);
      await scan(sourcesFor(root), db);
      db.change();
      await new Promise((done) => setTimeout(done, 20));
      const after = write(4);
      if (before.ctimeMs === after.ctimeMs) skip("this filesystem reported no metadata change");
      expect([after.ino, after.mtimeMs, after.size]).toEqual([before.ino, before.mtimeMs, before.size]);
      await scan(sourcesFor(root), db);
      expect(db.change().changed.map(([, r]) => r.input)).toEqual([4]);
    } finally { db.close(); }
  });

  it("re-reads a file rewritten in place with the same length", async () => {
    const root = tmp();
    mkdirSync(join(root, "claude/p"), { recursive: true });
    const f = join(root, "claude/p/s.jsonl");
    writeFileSync(f, claudeAssistant({ id: "m1", req: "r1", ts: "2026-10-18T09:00:00Z", input: 1, out: 1, cr: 0, cw: 0 }) + "\n");
    let res = await scan(sourcesFor(root), new HistoryDb());
    await new Promise((r) => setTimeout(r, 20));
    writeFileSync(f, claudeAssistant({ id: "m1", req: "r1", ts: "2026-10-18T09:00:00Z", input: 9, out: 9, cr: 0, cw: 0 }) + "\n");
    res = await scan(sourcesFor(root), res.cache);
    expect(mergedRecords(res.cache).map((r) => r.input)).toEqual([9]);
  });

  it("re-reads a file rewritten and grown, rather than appending to stale records", async () => {
    const root = tmp();
    mkdirSync(join(root, "claude/p"), { recursive: true });
    const f = join(root, "claude/p/s.jsonl");
    writeFileSync(f, claudeAssistant({ id: "m1", req: "r1", ts: "2026-10-18T09:00:00Z", input: 1, out: 1, cr: 0, cw: 0 }) + "\n");
    let res = await scan(sourcesFor(root), new HistoryDb());
    writeFileSync(f, [
      claudeAssistant({ id: "m7", req: "r7", ts: "2026-10-18T09:00:00Z", input: 7, out: 7, cr: 0, cw: 0 }),
      claudeAssistant({ id: "m8", req: "r8", ts: "2026-10-18T09:01:00Z", input: 8, out: 8, cr: 0, cw: 0 }),
    ].join("\n") + "\n");
    res = await scan(sourcesFor(root), res.cache);
    expect(mergedRecords(res.cache).map((r) => r.input)).toEqual([7, 8]);
  });

  it("keeps a missing cache field as not reported", async () => {
    const root = tmp();
    mkdirSync(join(root, "claude/p"), { recursive: true });
    writeFileSync(join(root, "claude/p/s.jsonl"), JSON.stringify({ type: "assistant", timestamp: "2026-10-18T09:00:00Z", requestId: "r", message: { id: "m", model: "claude-opus-5-5", usage: { input_tokens: 3, output_tokens: 4 } } }) + "\n");
    const [r] = mergedRecords((await scan(sourcesFor(root), new HistoryDb())).cache);
    expect(r).toMatchObject({ input: 3, output: 4, cacheRead: null, cacheWrite: null });
  });
});

describe("Codex record before its turn context", () => {
  it("takes the model of its own turn, even when the context line comes later", async () => {
    const root = tmp();
    mkdirSync(join(root, "codex/2026/10/19"), { recursive: true });
    writeFileSync(join(root, "codex/2026/10/19/rollout-c.jsonl"), [
      codexLine("turn_context", { turn_id: "t1", model: "gpt-6.1-sol", cwd: "/a" }),
      codexLine("token_usage_record", { turn_id: "t2", response_id: "r2", usage: cu(10, 0, 1, 0, 0) }),
      codexLine("turn_context", { turn_id: "t2", model: "codex-auto-review", cwd: "/b" }),
    ].join("\n") + "\n");
    const [r] = mergedRecords((await scan(sourcesFor(root), new HistoryDb())).cache);
    expect(r).toMatchObject({ model: "codex-auto-review", project: "/b" });
  });
});

describe("more edge cases", () => {
  it("re-reads when bytes far before the end were rewritten and the file grew", async () => {
    const root = tmp();
    mkdirSync(join(root, "claude/p"), { recursive: true });
    const f = join(root, "claude/p/s.jsonl");
    const filler = Array.from({ length: 60 }, (_, i) => JSON.stringify({ type: "user", i, pad: "x".repeat(100) })).join("\n"); // > 4 KB after the record
    writeFileSync(f, claudeAssistant({ id: "m1", req: "r1", ts: "2026-10-18T09:00:00Z", input: 1, out: 1, cr: 0, cw: 0 }) + "\n" + filler + "\n");
    let res = await scan(sourcesFor(root), new HistoryDb());
    const body = claudeAssistant({ id: "m1", req: "r1", ts: "2026-10-18T09:00:00Z", input: 9, out: 1, cr: 0, cw: 0 }) + "\n" + filler + "\n";
    writeFileSync(f, body + claudeAssistant({ id: "m2", req: "r2", ts: "2026-10-18T09:05:00Z", input: 80, out: 1, cr: 0, cw: 0 }) + "\n");
    res = await scan(sourcesFor(root), res.cache);
    expect(mergedRecords(res.cache).reduce((s, r) => s + r.input, 0)).toBe(89);
  });

  it("keeps the input split unknown when Codex omits the cached figure", async () => {
    const root = tmp();
    mkdirSync(join(root, "codex/2026/10/18"), { recursive: true });
    writeFileSync(join(root, "codex/2026/10/18/rollout-u.jsonl"), [
      codexLine("turn_context", { turn_id: "t1", model: "gpt-6.1-sol", cwd: "/a" }),
      codexLine("token_usage_record", { turn_id: "t1", response_id: "r1", usage: { input_tokens: 100, output_tokens: 0, total_tokens: 100 } }),
    ].join("\n") + "\n");
    const [r] = mergedRecords((await scan(sourcesFor(root), new HistoryDb())).cache);
    expect(r).toMatchObject({ input: 100, cacheRead: null, inputUnsplit: true });
  });
});

describe("Short Windows paths (8.3 names)", () => {
  const win = process.platform === "win32";
  // cmd's short form of an existing path; the path as given where its volume makes no short names.
  const short = (p: string) => execSync(`for %I in ("${p}") do @echo %~sI`, { encoding: "utf8", shell: "cmd.exe" }).trim();
  const line = (id: string, input: number, cwd?: string) => claudeAssistant({ id, req: `r-${id}`, ts: "2026-10-18T09:00:00Z", input, out: 1, cr: 0, cw: 0, cwd }) + "\n";
  const until = async (ok: () => boolean, ms: number) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 50)); return ok(); };

  it.runIf(win)("reads an append once through a watched short path", async ({ skip }) => {
    const root = tmp(), proj = join(root, "claude-projects", "a-long-project"), file = join(proj, "session.jsonl");
    mkdirSync(proj, { recursive: true });
    writeFileSync(file, line("m1", 1));
    const dir = short(join(root, "claude-projects"));
    if (!dir.includes("~")) skip("this volume makes no 8.3 names");
    const svc = new HistoryService(new HistoryDb(), () => [{ tool: "claude", dir, match: (n) => n.endsWith(".jsonl") }], () => {});
    await svc.rescan();
    svc.watch();
    try {
      await new Promise((r) => setTimeout(r, 300));
      appendFileSync(short(file), line("m2", 20));
      expect(await until(() => svc.count === 2, 3000)).toBe(true);
      expect([...svc.merged().values()].map((r) => r.input).sort((a, b) => a - b)).toEqual([1, 20]);
    } finally { svc.unwatch(); }
  });

  it.runIf(win)("shows a project recorded under its short and its long path once", async ({ skip }) => {
    const root = tmp(), proj = join(root, "my-long-project");
    mkdirSync(proj);
    mkdirSync(join(root, "claude"));
    const long = realpathSync.native(proj), s = short(proj);
    if (!s.includes("~")) skip("this volume makes no 8.3 names");
    writeFileSync(join(root, "claude", "s.jsonl"), line("m1", 1, long) + line("m2", 2, s));
    const recs = mergedRecords((await scan(sourcesFor(root), new HistoryDb())).cache);
    expect(recs.map((r) => r.project)).toEqual([long, long]);
  });

  it.runIf(win)("keeps every segment without a short name as written", ({ skip }) => {
    const root = tmp(), link = join(root, "link-to-target");
    mkdirSync(join(root, "target-folder"));
    symlinkSync(join(root, "target-folder"), link, "junction");
    const s = short(root);
    if (!s.includes("~")) skip("this volume makes no 8.3 names");
    expect(normalizeProject(join(s, "link-to-target"))).toBe(join(realpathSync.native(root), "link-to-target"));
    expect(normalizeProject(String.raw`C:\No-such-folder\LONGFO~1`)).toBe(String.raw`C:\No-such-folder\LONGFO~1`);
    expect(normalizeProject(String.raw`C:\Work\a~b`)).toBe(String.raw`C:\Work\a~b`);
  });

  it.runIf(win)("keeps a link named by its short name on the folder it links to", ({ skip }) => {
    const root = tmp(), links = join(root, "links"), link = join(links, "link-to-elsewhere"), namesake = join(links, "target-folder");
    mkdirSync(join(root, "target-folder"));
    mkdirSync(namesake, { recursive: true });
    symlinkSync(join(root, "target-folder"), link, "junction");
    const s = short(link);
    if (!s.includes("~")) skip("this volume makes no 8.3 names");
    expect(realpathSync.native(normalizeProject(s)!)).toBe(realpathSync.native(link));
  });

  it.runIf(win)("shows a project under a link's short and long name once when its target sits beside it", async ({ skip }) => {
    const root = tmp(), parent = join(root, "same-parent");
    mkdirSync(join(parent, "target-long-name"), { recursive: true });
    mkdirSync(join(root, "claude"));
    symlinkSync(join(parent, "target-long-name"), join(parent, "link-long-name"), "junction");
    const long = join(realpathSync.native(parent), "link-long-name"), s = short(long);
    if (!s.includes("~")) skip("this volume makes no 8.3 names");
    writeFileSync(join(root, "claude", "s.jsonl"), line("m1", 1, long) + line("m2", 2, s));
    const recs = mergedRecords((await scan(sourcesFor(root), new HistoryDb())).cache);
    expect(recs.map((r) => r.project)).toEqual([long, long]);
  });

  // A folder holding the junction link-long-name to target-long-name, beside the given extras.
  const linkFolder = (extras: (parent: string) => void) => {
    const parent = join(tmp(), "same-parent");
    mkdirSync(join(parent, "target-long-name"), { recursive: true });
    symlinkSync(join(parent, "target-long-name"), join(parent, "link-long-name"), "junction");
    extras(parent);
    const long = join(realpathSync.native(parent), "link-long-name");
    return { long, s: short(long) };
  };

  it.runIf(win)("keeps a link as written when its file id reads as zero", ({ skip }) => {
    const { s } = linkFolder((d) => mkdirSync(join(d, "a-first-folder")));
    if (!s.includes("~")) skip("this volume makes no 8.3 names");
    idLookup.hook = (_p, st) => Object.assign(st, { ino: 0n });
    expect(longPath(s)).toBe(s);
  });

  it.runIf(win)("keeps a link as written when another link shares its file id", ({ skip }) => {
    const { s } = linkFolder((d) => symlinkSync(join(d, "target-long-name"), join(d, "a-other-link"), "junction"));
    if (!s.includes("~")) skip("this volume makes no 8.3 names");
    idLookup.hook = (_p, st) => Object.assign(st, { ino: 7n });
    expect(longPath(s)).toBe(s);
  });

  it.runIf(win)("expands a link beside an entry that cannot be read", ({ skip }) => {
    const { long, s } = linkFolder((d) => writeFileSync(join(d, "a-locked-file"), ""));
    if (!s.includes("~")) skip("this volume makes no 8.3 names");
    idLookup.hook = (p, st) => { if (p.endsWith("a-locked-file")) throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" }); return st; };
    expect(longPath(s)).toBe(long);
  });
});

describe("Kept usage of deleted files", () => {
  const codexSources = (root: string): Source[] => [
    { tool: "codex", dir: join(root, "sessions"), match: (n) => n.startsWith("rollout-") && n.endsWith(".jsonl") },
    { tool: "codex", dir: join(root, "archived_sessions"), match: (n) => n.startsWith("rollout-") && n.endsWith(".jsonl") },
  ];

  it("lets a Codex rollout moved to archived_sessions replace the copy kept from its old place", async () => {
    const root = tmp();
    mkdirSync(join(root, "sessions/2026/10/18"), { recursive: true });
    mkdirSync(join(root, "archived_sessions"), { recursive: true });
    const from = join(root, "sessions/2026/10/18/rollout-m.jsonl"), to = join(root, "archived_sessions/rollout-m.jsonl");
    const first = [
      codexLine("session_meta", { id: "sess-m", cwd: "/home/u/p" }),
      codexLine("event_msg", { type: "token_count", info: { total_token_usage: cu(10, 0, 1), last_token_usage: cu(10, 0, 1) } }),
    ].join("\n") + "\n";
    writeFileSync(from, first);
    let res = await scan(codexSources(root), new HistoryDb());
    expect(mergedRecords(res.cache)).toHaveLength(1);
    rmSync(from);
    writeFileSync(to, first + [
      codexLine("turn_context", { turn_id: "t1", model: "gpt-6-astra", cwd: "/home/u/p" }),
      codexLine("token_usage_record", { turn_id: "t1", response_id: "r1", usage: cu(10, 0, 1) }),
    ].join("\n") + "\n");
    res = await scan(codexSources(root), res.cache);
    expect(mergedRecords(res.cache).map((r) => r.model)).toEqual(["gpt-6-astra"]);
    expect(Object.keys(res.cache.files)).toEqual([to]);
  });

  it("keeps a deleted file from a subfolder whose name starts with two dots", async () => {
    const root = tmp();
    mkdirSync(join(root, "claude/..logs"), { recursive: true });
    const f = join(root, "claude/..logs/s.jsonl");
    writeFileSync(f, claudeAssistant({ id: "m1", req: "r1", ts: "2026-10-18T09:00:00Z", input: 1, out: 1, cr: 0, cw: 0 }) + "\n");
    let res = await scan(sourcesFor(root), new HistoryDb());
    rmSync(f);
    res = await scan(sourcesFor(root), res.cache);
    expect(mergedRecords(res.cache)).toHaveLength(1);
  });

  it("keeps the usage of a file deleted before or while the app was closed across a reader-version update, and reads the others again", async () => {
    const root = tmp(), file = (n: string) => join(root, `claude/p/${n}.jsonl`), at = join(root, "h.db");
    mkdirSync(join(root, "claude/p"), { recursive: true });
    ["before", "while", "kept"].forEach((n, i) => writeFileSync(file(n), claudeAssistant({ id: n, req: n, ts: "2026-10-18T09:00:00Z", input: i + 1, out: 1, cr: 0, cw: 0 }) + "\n"));
    const svc = new HistoryService(new HistoryDb(at), () => sourcesFor(root), () => {});
    await svc.rescan();
    rmSync(file("before"));
    await svc.rescan();
    svc.close();
    rmSync(file("while"));
    const raw = new DatabaseSync(at);
    raw.exec("update meta set v = v - 1 where k = 'reader'; update rec set input = 99 where input = 3");
    raw.close();
    const next = new HistoryService(new HistoryDb(at), () => sourcesFor(root), () => {});
    expect(next.count).toBe(3);
    await next.rescan();
    expect(Array.from(next.merged().values(), (r) => r.input).sort()).toEqual([1, 2, 3]);
    next.close();
  });

  it("keeps the fullest copy of a response among the copies a deleted file held", async () => {
    const root = tmp();
    mkdirSync(join(root, "claude/p"), { recursive: true });
    const f = join(root, "claude/p/s.jsonl");
    writeFileSync(f, [1, 9].map((out) => claudeAssistant({ id: "m1", req: "r1", ts: "2026-10-18T09:00:00Z", input: 1, out, cr: 0, cw: 0 })).join("\n") + "\n");
    let res = await scan(sourcesFor(root), new HistoryDb());
    expect(mergedRecords(res.cache).map((r) => r.output)).toEqual([9]);
    rmSync(f);
    res = await scan(sourcesFor(root), res.cache);
    expect(mergedRecords(res.cache).map((r) => r.output)).toEqual([9]);
  });
});

describe("Project is the folder the session started in", () => {
  it("shows a Windows project once with or without the extended path prefix", () => {
    expect(normalizeProject("\\\\?\\f:\\Code\\books\\")).toBe(normalizeProject("F:/Code/books"));
    expect(normalizeProject("\\\\?\\UNC\\server\\share\\books")).toBe(normalizeProject("\\\\server\\share\\books"));
    expect(normalizeProject("/work/Books")).not.toBe(normalizeProject("/work/books"));
  });

  it("files a Claude response made in a subfolder under the session's starting folder, never under a drive or home", async () => {
    const root = tmp();
    mkdirSync(join(root, "claude/-home-u-kites/sess/subagents"), { recursive: true });
    mkdirSync(join(root, "claude/-home-u"), { recursive: true });
    writeFileSync(join(root, "claude/-home-u-kites/sess.jsonl"), [
      claudeAssistant({ id: "m1", req: "r1", ts: "2026-10-18T09:00:00Z", cwd: "/home/u/kites", input: 1, out: 1, cr: 0, cw: 0 }),
      claudeAssistant({ id: "m2", req: "r2", ts: "2026-10-18T09:01:00Z", cwd: "/home/u/kites/string", input: 1, out: 2, cr: 0, cw: 0 }),
      claudeAssistant({ id: "m3", req: "r3", ts: "2026-10-18T09:02:00Z", cwd: "/home/u/other", input: 1, out: 3, cr: 0, cw: 0 }),
    ].join("\n") + "\n");
    writeFileSync(join(root, "claude/-home-u-kites/sess/subagents/agent-1.jsonl"),
      claudeAssistant({ id: "m4", req: "r4", ts: "2026-10-18T09:03:00Z", cwd: "/home/u/kites/string/knots/loops", input: 1, out: 4, cr: 0, cw: 0 }) + "\n");
    writeFileSync(join(root, "claude/-home-u/s2.jsonl"),
      claudeAssistant({ id: "m5", req: "r5", ts: "2026-10-18T09:04:00Z", cwd: "/home/u/proj-x", input: 1, out: 5, cr: 0, cw: 0 }) + "\n");

    const byOut = new Map(mergedRecords((await scan(sourcesFor(root), new HistoryDb())).cache).map((r) => [r.output, r.project]));
    expect(byOut.get(1)).toBe("/home/u/kites");
    expect(byOut.get(2)).toBe("/home/u/kites");
    expect(byOut.get(4)).toBe("/home/u/kites");
    expect(byOut.get(3)).toBe("/home/u/other");
    expect(byOut.get(5)).toBe("/home/u/proj-x");
  });

  it("files a Codex turn made in a subfolder under the session's folder", async () => {
    const root = tmp();
    mkdirSync(join(root, "codex/2026/10/18"), { recursive: true });
    writeFileSync(join(root, "codex/2026/10/18/rollout-s.jsonl"), [
      codexLine("session_meta", { id: "sess-s", cwd: "/home/u/photo-archive" }),
      codexLine("turn_context", { turn_id: "t1", model: "gpt-6.1-sol", cwd: "/home/u/photo-archive/app/src" }),
      codexLine("token_usage_record", { turn_id: "t1", response_id: "a", usage: cu(10, 0, 1) }),
      codexLine("turn_context", { turn_id: "t2", model: "gpt-6.1-sol", cwd: "/home/u/elsewhere" }),
      codexLine("token_usage_record", { turn_id: "t2", response_id: "b", usage: cu(10, 0, 2) }),
    ].join("\n") + "\n");
    const byOut = new Map(mergedRecords((await scan(sourcesFor(root), new HistoryDb())).cache).map((r) => [r.output, r.project]));
    expect(byOut.get(1)).toBe("/home/u/photo-archive");
    expect(byOut.get(2)).toBe("/home/u/elsewhere");
  });

  it("keeps the same copy of a Claude response whichever copy is read first", () => {
    const copy = (project: string | null) => ({ key: "claude:m:r", ts: 1, tool: "claude" as const, model: "m", project, input: 1, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: 9 });
    for (const [a, b] of [[copy("/home/u/b-folder"), copy("/home/u/a-folder")], [copy(null), copy("/home/u/a-folder")]]) {
      expect(preferCopy(a, b).project).toBe("/home/u/a-folder");
      expect(preferCopy(b, a).project).toBe("/home/u/a-folder");
    }
    const outer = { ...copy("/home/u/z-proj"), project: "/home/u/z-proj" }, inner = copy("/home/u/z-proj/a-sub");
    expect(preferCopy(inner, outer).project).toBe("/home/u/z-proj");
    expect(preferCopy(outer, inner).project).toBe("/home/u/z-proj");
    const three = ["F:\\z", "F:\\Z\\kid", "F:\\b"].map(copy);
    const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
    expect(new Set(orders.map((o) => o.map((i) => three[i]).reduce((a, b) => preferCopy(a, b) as typeof a).project))).toEqual(new Set(["F:\\b"]));
  });

  it("leaves a folder that has sessions of its own as its own project, inside a folder another session started in", async () => {
    const root = tmp();
    mkdirSync(join(root, "claude/-home-u-toys"), { recursive: true });
    mkdirSync(join(root, "claude/-home-u-toys-boat"), { recursive: true });
    writeFileSync(join(root, "claude/-home-u-toys/s.jsonl"), [
      claudeAssistant({ id: "m1", req: "r1", ts: "2026-10-18T09:00:00Z", cwd: "/home/u/toys/boat/sails/blue", input: 1, out: 1, cr: 0, cw: 0 }),
      claudeAssistant({ id: "m2", req: "r2", ts: "2026-10-18T09:01:00Z", cwd: "/home/u/toys/other", input: 1, out: 2, cr: 0, cw: 0 }),
    ].join("\n") + "\n");
    writeFileSync(join(root, "claude/-home-u-toys-boat/s.jsonl"), claudeAssistant({ id: "m3", req: "r3", ts: "2026-10-18T09:02:00Z", cwd: "/home/u/toys/boat", input: 1, out: 3, cr: 0, cw: 0 }) + "\n");
    const byOut = new Map(mergedRecords((await scan(sourcesFor(root), new HistoryDb())).cache).map((r) => [r.output, r.project]));
    expect(byOut.get(1)).toBe("/home/u/toys/boat");
    expect(byOut.get(2)).toBe("/home/u/toys");
  });

  it("matches Windows folders whatever their case or long-path prefix, and never rolls up to a home folder or /root", async () => {
    const root = tmp();
    mkdirSync(join(root, "codex/2026/10/18"), { recursive: true });
    const rollout = (name: string, start: string, cwds: string[]) => writeFileSync(join(root, `codex/2026/10/18/rollout-${name}.jsonl`), [
      codexLine("session_meta", { id: `s-${name}`, cwd: start }),
      ...cwds.flatMap((cwd, i) => [codexLine("turn_context", { turn_id: `t${i}`, model: "m", cwd }), codexLine("token_usage_record", { turn_id: `t${i}`, response_id: `${name}${i}`, usage: cu(10, 0, i + 1) })]),
    ].join("\n") + "\n");
    rollout("a", "F:\\Code\\app", ["F:\\code\\app\\src", "\\\\?\\F:\\Code\\app\\docs"]);
    rollout("b", "C:\\users\\me", ["C:\\users\\me\\notes"]);
    rollout("c", "/root", ["/root/work"]);
    const byKey = new Map(mergedRecords((await scan(sourcesFor(root), new HistoryDb())).cache).map((r) => [r.output + r.model + r.project, r.project]));
    const projects = [...byKey.values()].sort();
    expect(projects).toEqual(["/root/work", "C:\\users\\me\\notes", "F:\\Code\\app", "F:\\Code\\app"].sort());
  });

  it("merges only the new subagent's responses when a session's subagent folder appears", async () => {
    const root = tmp(), projects = join(root, "claude/projects");
    const sources: Source[] = [{ tool: "claude", dir: projects, match: (n) => n.endsWith(".jsonl") }];
    mkdirSync(join(projects, "-home-u-kites/sess/subagents"), { recursive: true });
    mkdirSync(join(projects, "-home-u-other"), { recursive: true });
    writeFileSync(join(projects, "-home-u-kites/sess.jsonl"), claudeAssistant({ id: "m1", req: "r1", ts: "2026-10-18T09:00:00Z", cwd: "/home/u/kites", input: 1, out: 1, cr: 0, cw: 0 }) + "\n");
    writeFileSync(join(projects, "-home-u-other/s.jsonl"), claudeAssistant({ id: "m2", req: "r2", ts: "2026-10-18T09:01:00Z", cwd: "/home/u/other", input: 1, out: 2, cr: 0, cw: 0 }) + "\n");
    const before = (await scan(sources, new HistoryDb())).cache;
    before.change();
    writeFileSync(join(projects, "-home-u-kites/sess/subagents/agent-1.jsonl"), claudeAssistant({ id: "m3", req: "r3", ts: "2026-10-18T09:02:00Z", cwd: "/home/u/kites/string", input: 1, out: 3, cr: 0, cw: 0 }) + "\n");
    const after = (await scan(sources, before)).cache;
    const change = after.change();

    expect(change.added.map(([, r]) => [r.output, r.project])).toEqual([[3, "/home/u/kites"]]);
    expect(change.changed).toEqual([]);
  });
});

describe("format change: the share of skipped lines", () => {
  /** A Claude Code file of `total` lines, `bad` of them cut off mid-line. */
  const file = (total: number, bad: number) => Array.from({ length: total }, (_, i) => (i < bad ? '{"type":"assistant","message":{"usage":{"input_tok' : claudeAssistant({ id: `m${i}`, req: `r${i}`, ts: "2026-10-18T09:00:00Z", input: 1, out: 1, cr: 0, cw: 0 }))).join("\n") + (total ? "\n" : "");
  const health = async (text: string) => {
    const root = tmp();
    mkdirSync(join(root, "claude/p"), { recursive: true });
    writeFileSync(join(root, "claude/p/s.jsonl"), text);
    return readHealth((await scan(sourcesFor(root), new HistoryDb())).cache).claude!;
  };

  it("4.9% of the newest lines skipped is not a format change", async () => {
    expect((await health(file(1000, 49))).changed).toBeNull();
  });

  it("5.1% of the newest lines skipped is a format change", async () => {
    expect((await health(file(1000, 51))).changed).toEqual({ kind: "skipped", skipped: 51, lines: 1000 });
  });

  it("a file with no lines is not a format change", async () => {
    const h = await health(file(0, 0));
    expect([h.lines, h.changed]).toEqual([0, null]);
  });

  it("the flag returns after a restart and clears when the file reads again", async () => {
    const root = tmp();
    mkdirSync(join(root, "claude/p"), { recursive: true });
    const f = join(root, "claude/p/s.jsonl");
    writeFileSync(f, file(100, 10));
    const at = join(root, "h.db"), svc = new HistoryService(new HistoryDb(at), () => sourcesFor(root), () => {});
    await svc.rescan();
    expect(svc.status.health.claude!.changed).toMatchObject({ kind: "skipped" });
    svc.close();
    const next = new HistoryService(new HistoryDb(at), () => sourcesFor(root), () => {});
    expect(next.status.health.claude!.changed).toMatchObject({ kind: "skipped" });
    await next.rescan();
    expect(next.status.health.claude!.changed).toMatchObject({ kind: "skipped" });
    writeFileSync(f, file(100, 0));
    await next.rescan();
    expect(next.status.health.claude!.changed).toBeNull();
    next.close();
  });

  it("judges each tool on its newest files, so an old file that read badly doesn't flag it", async () => {
    const root = tmp();
    mkdirSync(join(root, "claude/p"), { recursive: true });
    writeFileSync(join(root, "claude/p/old.jsonl"), file(100, 50));
    utimesSync(join(root, "claude/p/old.jsonl"), new Date("2026-10-01"), new Date("2026-10-01"));
    writeFileSync(join(root, "claude/p/new.jsonl"), file(600, 0));
    expect(readHealth((await scan(sourcesFor(root), new HistoryDb())).cache).claude!.changed).toBeNull();
  });

  it("a new file read badly beside a long older one is flagged", async () => {
    const root = tmp();
    mkdirSync(join(root, "claude/p"), { recursive: true });
    writeFileSync(join(root, "claude/p/old.jsonl"), file(2000, 0));
    utimesSync(join(root, "claude/p/old.jsonl"), new Date("2026-10-01"), new Date("2026-10-01"));
    writeFileSync(join(root, "claude/p/new.jsonl"), file(40, 40));
    expect(readHealth((await scan(sourcesFor(root), new HistoryDb())).cache).claude!.changed).toEqual({ kind: "skipped", skipped: 40, lines: 40 });
  });

  it("a file an older reader cached gains counts when it grows, and renamed usage in it is flagged across a restart", async () => {
    const root = tmp();
    mkdirSync(join(root, "claude/p"), { recursive: true });
    const f = join(root, "claude/p/s.jsonl");
    writeFileSync(f, file(100, 0));
    const at = join(root, "h.db"), old = (await scan(sourcesFor(root), new HistoryDb(at))).cache;
    for (const [p, e] of Object.entries(old.files)) old.set(p, { ...e, lines: undefined, unknown: undefined, version: undefined });
    old.change(); old.save(); old.close();
    appendFileSync(f, file(30, 0).replace(/"type":"assistant"/g, '"type":"assistant_turn"').replace(/"id":"m/g, '"id":"n'));
    const svc = new HistoryService(new HistoryDb(at), () => sourcesFor(root), () => {});
    await svc.rescan();
    expect(svc.status.health.claude!.changed).toEqual({ kind: "unknown", types: ["assistant_turn"] });
    expect(svc.count).toBe(100);
    svc.close();
    const next = new HistoryService(new HistoryDb(at), () => sourcesFor(root), () => {});
    expect(next.status.health.claude!.changed).toEqual({ kind: "unknown", types: ["assistant_turn"] });
    next.close();
  });
});
