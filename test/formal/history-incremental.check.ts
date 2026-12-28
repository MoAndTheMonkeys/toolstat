// Bounded exhaustive check of the incremental history reader (src/main/history/scan.ts).
//
// Property: however the tools' writes and Toolstat's full and live reads interleave, the next full read
// leaves the same merged history (every response once, with the same tokens, model, project and time) as
// one fresh read of the same files from an empty cache, with the same count of skipped lines, once the files
// a tool deleted are set aside: those keep their usage as last read (marked gone), and none is still on disk.
//
// For each group of files in GROUPS, every sequence of up to DEPTH of its operations is run against real files
// in a temp folder, through the real scan(), readLines(), parsers and HistoryDb. Then SAMPLES longer seeded
// random sequences. "Fresh" is checked twice: against a new store that reads the files once, and against
// reference.ts, which merges every copy in one pass without the store.
// Assumption: a write changes the file's size, modified time or change time. Each write advances the modified
// time with utimes, except a rewrite that preserves it on a filesystem that reports a new change time.
// After every live and full read it also checks what the page keeps from the changes the store reports, sent through
// toWire() and fromWire(): it must equal the store's whole merged history. Each change must hold exactly the added,
// changed and removed responses between the two histories, and the count and each tool's earliest response must match it.
// After every full read it must match reference.ts too, and going back to the save made there (as after a failed write)
// must leave the same files and history.
//
// Run: pnpm verify:history   (TS_FV_DEPTH, TS_FV_SAMPLES, TS_FV_LEN and TS_FV_SEED change the bound)
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { expect, it } from "vitest";
import type { ToolId, UsageRecord } from "@shared/types";
import { fromWire, toWire } from "@shared/wire";
import { HistoryDb, keyId } from "../../src/main/history/db";
import { scan, skippedLines, type Source } from "../../src/main/history/scan";
import { mergeWhole, type RawFile, readWhole } from "./reference";

const DEPTH = Number(process.env.TS_FV_DEPTH ?? 3);
const SAMPLES = Number(process.env.TS_FV_SAMPLES ?? 300);
const LEN = Number(process.env.TS_FV_LEN ?? 24);
const SEED = Number(process.env.TS_FV_SEED ?? 1);

// Lines shaped like the real records (see test/history.test.ts). Usage numbers are 4 digits so a rewrite
// in place keeps the file's length.
const claude = (id: string, req: string, out: number, cwd = "F:\\Code\\proj-a") => JSON.stringify({
  type: "assistant", uuid: `u-${id}-${out}`, timestamp: "2026-10-18T09:00:00Z", requestId: req, sessionId: "s1", cwd,
  message: { model: "claude-opus-5-5", id, usage: { input_tokens: 1200, cache_creation_input_tokens: 3000, cache_read_input_tokens: 4000, output_tokens: out } },
});
const codex = (type: string, payload: object, ts = "2026-10-18T10:00:00.000Z") => JSON.stringify({ timestamp: ts, type, payload });
const cu = (input: number, cached: number, out: number) => ({ input_tokens: input, cached_input_tokens: cached, output_tokens: out, total_tokens: input + out });

const museLine = (id: string, payload_type: string, payload: object, micros = 1792000062000000) =>
  JSON.stringify({ schema_version: 1, id, stream: { kind: "session", id: "s" }, sequence: 1, recorded_at: micros, record_type: "event", payload_type, payload });
const museMeta = (id: string, workspace: string) => museLine(id, "runtime.session.metadata", { kind: "metadata", record: { workspace_root: workspace } });
const museDone = (id: string, micros: number, out: number) =>
  museLine(id, "runtime.session", { kind: "run", run_id: "r", event: { kind: "model_completed", usage: { input_tokens: 1200, output_tokens: out }, duration_ms: 100, finish_reason: "stop", model: "muse-wonder-full-1.0" } }, micros);

const grokTurn = (event: string, ms: number, out: number) => {
  const u = { inputTokens: 5000, outputTokens: out, cachedReadTokens: 3000, cacheCreationTokens: 0 };
  return JSON.stringify({ timestamp: Math.floor(ms / 1000), method: "_x.ai/session/update", params: { sessionId: "g", update: { sessionUpdate: "turn_completed", usage: { ...u, modelUsage: { "grok-4.7": u } } }, _meta: { eventId: event, agentTimestampMs: ms } } });
};
const kimiUse = (agent: string, ms: number, out: number, scope = "turn") =>
  JSON.stringify({ type: "usage.record", agentId: agent, model: "kimi-code/k3", usage: { inputOther: 1200, output: out, inputCacheRead: 4000, inputCacheCreation: 0 }, usageScope: scope, time: ms });

const piHead = (cwd: string, at: string, parent?: string) => JSON.stringify({ type: "session", version: 3, id: "s", timestamp: at, cwd, ...(parent ? { parentSession: parent } : {}) });
const piReply = (id: string, at: string, out: number) =>
  JSON.stringify({ type: "message", id, parentId: "p", timestamp: at, message: { role: "assistant", model: "example/model-a", provider: "openrouter", responseId: `gen-${id}`, usage: { cacheRead: 3000, cacheWrite: 0, totalTokens: 4200 + out, input: 1200, output: out } } });
const piTool = (id: string, at: string, out: number) =>
  JSON.stringify({ type: "message", id, parentId: "p", timestamp: at, message: { role: "toolResult", toolCallId: "c", toolName: "a_tool", usage: { input: 2000, output: out, cacheRead: 0, cacheWrite: 0, totalTokens: 2000 + out }, isError: false, timestamp: 1 } });

type Script = { tool: ToolId; rel: string; lines: string[] };
/**
 * What each tool writes, line by line, in groups checked one at a time so the exhaustive part stays small.
 * claudeB is a forked session holding a copy of a response from claudeA with the same output from another folder, so
 * the tie order decides which folder it gets, and a response made in a folder inside the Codex session's start folder,
 * whose project moves when the rollout's first line is read or cut. museKid and museKid2 are Muse subagents of museParent: museKid records no workspace, so its responses take the parent's, which the parent changes midway;
 * museKid2 records its own. No two Muse files share a response: which copy wins then depends on file order.
 * piFork is a Pi session forked from piMain into a shorter folder: it copies p1 and the tool result t1, which keep
 * piMain's folder however the files are read, and both files take their folder from their first line.
 */
const GROUPS: Record<string, Record<string, Script>> = {
  "Claude Code and Codex": {
    claudeA: { tool: "claude", rel: "claude/proj-a/s1.jsonl", lines: [
      '{"type":"assistant","message":{"usage":{"input_tok',
      claude("msg_1", "req_1", 1008), // an early copy with a partial output count
      claude("msg_1", "req_1", 1500),
      claude("msg_2", "req_2", 2050),
    ] },
    // msg_3 was made inside the folder the Codex session started in, so its project is proj-c once the rollout's first line is read.
    claudeB: { tool: "claude", rel: "claude/proj-a/s2.jsonl", lines: [claude("msg_1", "req_1", 1500, "F:\\Code\\proj-b"), claude("msg_3", "req_3", 3070, "F:\\Code\\proj-c\\sub")] },
    codex: { tool: "codex", rel: "codex/2026/10/18/rollout-x.jsonl", lines: [
      codex("session_meta", { id: "sess-x", cwd: "F:\\Code\\proj-c" }),
      // An older-style count before the first usage record: dropped once the file has usage records.
      codex("event_msg", { type: "token_count", info: { total_token_usage: cu(1100, 1000, 1010), last_token_usage: cu(1100, 1000, 1010) } }),
      codex("turn_context", { turn_id: "t1", model: "gpt-6-astra", cwd: "F:\\Code\\proj-c" }),
      codex("token_usage_record", { turn_id: "t1", response_id: "r1", usage: cu(5000, 4000, 1500) }),
      // A record before its own turn's context line (seen for compaction).
      codex("token_usage_record", { turn_id: "t2", response_id: "r2", usage: cu(6000, 5000, 1600) }),
      codex("turn_context", { turn_id: "t2", model: "gpt-6-luna", cwd: "F:\\Code\\proj-d" }),
    ] },
  },
  "Preserved modified time": {
    restored: { tool: "claude", rel: "claude/p/restored.jsonl", lines: [claude("m1", "r1", 1001), claude("m2", "r2", 1002)] },
  },
  "Codex forks": {
    original: { tool: "codex", rel: "codex/rollout-original.jsonl", lines: [
      codex("session_meta", { id: "original", cwd: "/work/books" }),
      codex("event_msg", { type: "token_count", info: { total_token_usage: cu(1100, 1000, 1010), last_token_usage: cu(1100, 1000, 1010) } }),
    ] },
    fork: { tool: "codex", rel: "codex/rollout-fork.jsonl", lines: [
      codex("session_meta", { id: "child", session_id: "original", forked_from_id: "original", cwd: "/work/music" }, "2026-10-19T10:00:00Z"),
      codex("event_msg", { type: "token_count", info: { total_token_usage: cu(1100, 1000, 1010), last_token_usage: cu(1100, 1000, 1010) } }, "2026-10-19T10:00:00Z"),
    ] },
  },
  // Claude Code files sessions under projects/<start folder encoded>/ and a session's subagents in a folder below it.
  "Claude Code session folders": {
    claudeMain: { tool: "claude", rel: "claude/projects/f--code-proj-e/s9.jsonl", lines: [claude("msg_7", "req_7", 1007, "F:\\Code\\proj-e"), claude("msg_8", "req_8", 1008, "F:\\Code\\proj-e\\sub")] },
    claudeSub: { tool: "claude", rel: "claude/projects/f--code-proj-e/s9/subagents/agent-a1.jsonl", lines: [claude("msg_9", "req_9", 1009, "F:\\Code\\proj-e\\sub\\deep")] },
    claudeOwn: { tool: "claude", rel: "claude/projects/f--code-proj-e-sub/s10.jsonl", lines: [claude("msg_10", "req_10", 1010, "F:\\Code\\proj-e\\sub")] },
  },
  Muse: {
    museParent: { tool: "muse", rel: "muse/abc/session.jsonl", lines: [museMeta("m1", "F:\\Code\\photo-archive"), museDone("e1", 1792000062000000, 1001), museMeta("m2", "F:\\Code\\other"), museDone("e2", 1792000063000000, 1002)] },
    museKid: { tool: "muse", rel: "muse/abc/subagent/kid/session.jsonl", lines: [museDone("e3", 1792000064000000, 1003), museDone("e4", 1792000065000000, 1004)] },
    museKid2: { tool: "muse", rel: "muse/abc/subagent/kid2/session.jsonl", lines: [museDone("e5", 1792000066000000, 1005), museMeta("m3", "F:\\Code\\own"), museDone("e6", 1792000067000000, 1006)] },
  },
  "Grok and Kimi": {
    grok: { tool: "grok", rel: "grok/F%3A%5CCode%5Capp/g1/updates.jsonl", lines: [grokTurn("g1-3", 1792000060000, 1001), JSON.stringify({ params: { update: { sessionUpdate: "agent_message_chunk" } } }), grokTurn("g1-9", 1792000070000, 1002)] },
    kimiMain: { tool: "kimi", rel: "kimi/wd_app/session_x/agents/main/wire.jsonl", lines: [kimiUse("main", 1790000010000, 2001), kimiUse("main", 1790000020000, 2002), kimiUse("main", 1790000030000, 4003, "session")] },
    kimiAgent: { tool: "kimi", rel: "kimi/wd_app/session_x/agents/agent-0/wire.jsonl", lines: [kimiUse("agent-0", 1790000010000, 2004), kimiUse("agent-0", 1790000040000, 2005)] },
  },
  "Kimi state written late": {
    kimiLate: { tool: "kimi", rel: "kimi/wd_app/session_late/agents/main/wire.jsonl", lines: [kimiUse("main", 1790000010000, 2001), kimiUse("main", 1790000020000, 2002)] },
  },
  Pi: {
    piMain: { tool: "pi", rel: "pi/--F--Code-pi-app--/2026-12-08T09-00-00-000Z_s1.jsonl", lines: [piHead("F:\\Code\\pi-app", "2026-12-08T09:00:00.000Z"), piReply("p1", "2026-12-08T09:00:15.000Z", 1001), piTool("t1", "2026-12-08T09:00:20.000Z", 1005), piReply("p2", "2026-12-08T09:01:00.000Z", 1002)] },
    piFork: { tool: "pi", rel: "pi/--F--Code--/2026-12-08T09-20-00-000Z_s2.jsonl", lines: [piHead("F:\\Code", "2026-12-08T09:20:00.000Z", "s1.jsonl"), piReply("p1", "2026-12-08T09:00:15.000Z", 1001), piTool("t1", "2026-12-08T09:00:20.000Z", 1005), piReply("p3", "2026-12-08T10:00:00.000Z", 1003)] },
  },
};

type Op = { kind: "append" | "half" | "rewrite" | "truncate" | "delete" | "live" | "state"; file: string } | { kind: "full" };
const opsOf = (files: string[]): Op[] => [
  ...files.flatMap((file) => (["append", "half", "rewrite", "truncate", "delete", "live"] as const).map((kind) => ({ kind, file }))),
  ...(files.includes("kimiLate") ? [{ kind: "state" as const, file: "kimiLate" }] : []),
  { kind: "full" },
];
const show = (o: Op) => (o.kind === "full" ? "full read" : `${o.kind} ${o.file}`);

class World {
  constructor(readonly scripts: Record<string, Script>) {}
  root = mkdtempSync(join(tmpdir(), "toolstat-fv-"));
  cache = new HistoryDb();
  /** The page's records by key, as it holds them after each update it was sent. */
  page = new Map<string, UsageRecord>();
  /** Per file: complete lines written so far, and whether half of the next line is on disk. */
  state: Record<string, { written: number; half: boolean }> = {};
  /** What each deleted file held at the last read before it went, which the cache must keep. */
  kept = new Map<string, string>();
  /** Every file as reference.ts read it at the last full read. */
  raw: Record<string, RawFile> = {};
  clock = Date.parse("2026-10-18T12:00:00Z");
  sources: Source[] = [
    { tool: "claude", dir: join(this.root, "claude"), match: (n) => n.endsWith(".jsonl") },
    { tool: "codex", dir: join(this.root, "codex"), match: (n) => n.startsWith("rollout-") && n.endsWith(".jsonl") },
    { tool: "muse", dir: join(this.root, "muse"), match: (n) => n === "session.jsonl" },
    { tool: "grok", dir: join(this.root, "grok"), match: (n) => n === "updates.jsonl" },
    { tool: "kimi", dir: join(this.root, "kimi"), match: (n) => n === "wire.jsonl" },
    { tool: "pi", dir: join(this.root, "pi"), match: (n) => n.endsWith(".jsonl") },
  ];
  /** Kimi keeps a session's working folder beside its agents' files. */
  init(): this {
    mkdirSync(join(this.root, "kimi/wd_app/session_x"), { recursive: true });
    writeFileSync(join(this.root, "kimi/wd_app/session_x/state.json"), JSON.stringify({ cwd: "F:\Code\app" }));
    return this;
  }
  path = (f: string) => join(this.root, this.scripts[f].rel);
  touch(f: string) { this.clock += 1000; utimesSync(this.path(f), this.clock / 1000, this.clock / 1000); }

  async read(trace: Op[], opts?: Parameters<typeof scan>[3]): Promise<void> {
    const was = this.cache.merged();
    await scan(this.sources, this.cache, undefined, opts);
    // A deleted file that came back and has now been read again holds its own usage.
    for (const p of [...this.kept.keys()]) if (existsSync(p) && this.cache.files[p] && !this.cache.files[p].gone) this.kept.delete(p);
    const c = this.cache.change(), whole = this.cache.merged(), all = World.sorted(whole);
    // As HistoryService sends it: what the read changed, nothing when nothing changed.
    if (c.added.length + c.changed.length + c.removed.length) fromWire(structuredClone(toWire({ change: c })), this.page);
    const page = World.sorted(this.page), got = { added: c.added.map(([k]) => k).sort(), changed: c.changed.map(([k]) => k).sort(), removed: [...c.removed].sort() };
    const same = (k: string) => isDeepStrictEqual(was.get(k), whole.get(k));
    const want = { added: [...whole.keys()].filter((k) => !was.has(k)).sort(), changed: [...whole.keys()].filter((k) => was.has(k) && !same(k)).sort(), removed: [...was.keys()].filter((k) => !whole.has(k)).sort() };
    const fail = (what: string, a: unknown, b: unknown) => { throw new Error(`${what} after:\n  ${trace.map(show).join("\n  ")}\nfound:  ${JSON.stringify(a)}\nwanted: ${JSON.stringify(b)}`); };
    if (!isDeepStrictEqual(page, all)) fail("The page's history differs from the store's", page, all);
    if (!isDeepStrictEqual(got, want)) fail("The change differs from the two histories", got, want);
    const first: Record<string, number> = {};
    for (const r of whole.values()) first[r.tool] = Math.min(first[r.tool] ?? Infinity, r.ts);
    const known = Object.fromEntries(Object.entries(this.cache.earliest).filter(([, t]) => t != null));
    if (this.cache.count !== whole.size || !isDeepStrictEqual(known, first)) fail("The count or the earliest response differs", [this.cache.count, known], [whole.size, first]);
    if (opts) return;
    for (const [p, f] of Object.entries(this.raw)) if (!existsSync(p)) f.gone = true;
    for (const { tool, rel } of Object.values(this.scripts)) { const p = join(this.root, rel); if (existsSync(p)) { if (this.raw[p]?.gone) delete this.raw[p]; this.raw[p] = readWhole(tool, p); } }
    // What a live read alone saw of a file since deleted is in no full read, so the reference holds only files both know.
    if (Object.entries(this.cache.files).every(([p, e]) => !e.gone || this.kept.get(p) === this.last.get(p))) {
      const plain = World.sorted(new Map([...mergeWhole(this.raw)].map(([k, r]) => [keyId(k), r])));
      if (!isDeepStrictEqual(all, plain)) fail("The store's history differs from merging every copy at once", all, plain);
    }
    for (const p of Object.keys(this.cache.files)) if (!this.cache.files[p].gone) this.last.set(p, this.held(p));
    const files = structuredClone(this.cache.files);
    this.cache.save();
    this.cache.revert();
    if (!isDeepStrictEqual(JSON.parse(JSON.stringify(this.cache.files)), JSON.parse(JSON.stringify(files))) || !isDeepStrictEqual(World.sorted(this.cache.merged()), all)) fail("The saved history differs", World.sorted(this.cache.merged()), all);
  }
  /** What each file on disk held at the last full read. */
  last = new Map<string, string>();
  held = (p: string) => JSON.stringify(this.cache.recordsIn(p));

  async apply(o: Op, trace: Op[]): Promise<void> {
    if (o.kind === "full") return this.read(trace);
    const p = this.path(o.file), s = (this.state[o.file] ??= { written: 0, half: false }), lines = this.scripts[o.file].lines;
    if (o.kind === "state") {
      const session = join(this.root, "kimi/wd_app/session_late");
      mkdirSync(session, { recursive: true });
      writeFileSync(join(session, "state.json"), JSON.stringify({ cwd: "/work/garden" }));
      return;
    }
    // The watcher saw the file change: a live read of just that file, as HistoryService.rescan(true) does.
    if (o.kind === "live") return existsSync(p) ? this.read(trace, { quick: true, paths: [{ path: p, tool: this.scripts[o.file].tool }] }) : undefined;
    if (o.kind === "append" || o.kind === "half") {
      if (s.written >= lines.length) return;
      mkdirSync(join(p, ".."), { recursive: true });
      const line = lines[s.written] + "\n", cut = Math.floor(line.length / 2);
      if (o.kind === "half") { if (s.half) return; appendFileSync(p, line.slice(0, cut)); s.half = true; }
      else { appendFileSync(p, s.half ? line.slice(cut) : line); s.half = false; s.written++; }
      this.touch(o.file);
      return;
    }
    if (!existsSync(p)) return;
    if (o.kind === "delete") {
      const e = this.cache.files[p];
      if (e && !e.gone) this.kept.set(p, this.held(p));
      rmSync(p); s.written = 0; s.half = false; return;
    }
    const text = readFileSync(p, "utf8");
    if (o.kind === "rewrite") {
      // The tool rewrites a usage figure in place: same length, different tokens. The last complete line's
      // figure, so the change reaches the merged history (earlier copies can be outranked or dropped).
      const done = text.slice(0, text.lastIndexOf("\n") + 1);
      const [key, found] = ['"output_tokens":', '"outputTokens":', '"output":'].map((k) => [k, done.lastIndexOf(k)] as const).reduce((a, b) => (b[1] > a[1] ? b : a));
      if (found < 0) return;
      const at = found + key.length + 3;
      const before = o.file === "restored" ? statSync(p) : null;
      writeFileSync(p, text.slice(0, at) + String((Number(text[at]) + 1) % 10) + text.slice(at + 1));
      if (before) {
        utimesSync(p, before.mtimeMs / 1000, before.mtimeMs / 1000);
        if (statSync(p).ctimeMs !== before.ctimeMs) return;
      }
      this.touch(o.file);
      return;
    }
    // truncate: drop the last complete line and any half line.
    if (s.written === 0 && !s.half) return;
    s.written = Math.max(0, s.written - (s.half ? 0 : 1)); s.half = false;
    const keep = text.split("\n").slice(0, s.written).map((l) => l + "\n").join("");
    truncateSync(p, Buffer.byteLength(keep));
    this.touch(o.file);
  }

  /** The merged history in a comparable form: one entry per response key. */
  static sorted(m: Map<string, UsageRecord>) { return [...m].sort(([a], [b]) => a.localeCompare(b)); }
  async check(trace: Op[]): Promise<void> {
    await this.read([...trace, { kind: "full" }]);
    const fresh = new HistoryDb();
    await scan(this.sources, fresh);
    const steps = [...trace.map(show), "full read"].join("\n  ");
    const onDisk = Object.entries(this.cache.files).filter(([p, e]) => e.gone && existsSync(p)).map(([p]) => p);
    if (onDisk.length) throw new Error(`A file on disk is marked deleted after:\n  ${steps}\n  ${onDisk.join(", ")}`);
    const gone = Object.entries(this.cache.files).filter(([, e]) => e.gone).map(([p]) => [p, this.held(p)]).sort();
    const expected = [...this.kept].filter(([p]) => !existsSync(p)).sort();
    if (JSON.stringify(gone) !== JSON.stringify(expected)) throw new Error(`Kept usage of deleted files differs from what they held after:\n  ${steps}`);
    const present = this.cache;
    for (const [p] of gone) present.drop(p);
    const counts = (c: HistoryDb) => JSON.stringify(Object.entries(c.files).filter(([, e]) => !e.gone).map(([p, e]) => [p, e.lines, e.unknown, e.version]).sort());
    if (counts(present) !== counts(fresh)) throw new Error(`Line counts differ from a fresh read after:
  ${steps}
${counts(present)}
${counts(fresh)}`);
    const got = World.sorted(present.merged()), want = World.sorted(fresh.merged());
    if (JSON.stringify(got) !== JSON.stringify(want) || skippedLines(present) !== skippedLines(fresh)) {
      throw new Error(`Incremental history differs from a fresh read after:\n  ${steps}\n` +
        `incremental: ${JSON.stringify(got.map(([k, r]) => [k, r.output, r.input, r.project, r.model]))}, skipped ${skippedLines(present)}\n` +
        `fresh:       ${JSON.stringify(want.map(([k, r]) => [k, r.output, r.input, r.project, r.model]))}, skipped ${skippedLines(fresh)}`);
    }
    fresh.close();
  }
  dispose() { this.cache.close(); rmSync(this.root, { recursive: true, force: true }); }
}

async function run(scripts: Record<string, Script>, trace: Op[]) {
  const w = new World(scripts).init();
  try { for (let i = 0; i < trace.length; i++) await w.apply(trace[i], trace.slice(0, i + 1)); await w.check(trace); } finally { w.dispose(); }
}

/** Every sequence of length 0..depth, depth first. */
function* sequences(depth: number, ops: Op[], prefix: Op[] = []): Generator<Op[]> {
  yield prefix;
  if (prefix.length < depth) for (const o of ops) yield* sequences(depth, ops, [...prefix, o]);
}

// A small seeded generator (mulberry32) so a failing random sequence can be replayed with TS_FV_SEED.
function rng(seed: number) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

for (const [group, scripts] of Object.entries(GROUPS)) {
  const files = Object.keys(scripts), ops = opsOf(files);

  it(`${group}: every sequence of up to ${DEPTH} writes and reads ends in the fresh-read history`, async () => {
    let n = 0;
    for (const s of sequences(DEPTH, ops)) { await run(scripts, s); n++; }
    expect(n).toBeGreaterThan(0);
    console.log(`${group}: exhaustive, ${n} sequences of up to ${DEPTH} operations, over ${ops.length} operations`);
  }, 600_000);

  it(`${group}: ${SAMPLES} random sequences of ${LEN} operations (seed ${SEED}) end in the fresh-read history`, async () => {
    const r = rng(SEED);
    // Writes are weighted up so files grow far enough for rewrites and truncation to matter.
    // Half the samples stay on one file, so the long single-file stories (read, rewrite, grow, live read) happen.
    const pick = (ops: Op[]) => () => { const o = ops[Math.floor(r() * ops.length)]; return o.kind !== "full" && r() < 0.35 ? { kind: "append" as const, file: o.file } : o; };
    for (let i = 0; i < SAMPLES; i++) {
      const focus = i % 2 ? files[Math.floor(r() * files.length)] : null;
      await run(scripts, Array.from({ length: LEN }, pick(focus ? ops.filter((o) => o.kind === "full" || o.file === focus) : ops)));
    }
  }, 600_000);
}
