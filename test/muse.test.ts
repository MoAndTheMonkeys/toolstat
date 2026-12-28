// Muse Code tokens from its session files, and the folder choice that gates every history reader.
// Line shapes follow Muse 1.4 files; every value is made up.
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { ToolId } from "@shared/types";
import { newCounters, newMuseState, parseMuseLine, type KeyedRecord } from "../src/main/history/parse";
import { HistoryDb, keyId } from "../src/main/history/db";
import { scan, type FileEntry } from "../src/main/history/scan";
import { sourcesFor } from "../src/main/history/service";
import { historyDirs } from "../src/main/tools";
import { cleanDashboards, defaultDashboard } from "../src/shared/dashboards";
import { mergedRecords } from "./merged";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "toolstat-muse-")); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const meta = (id: string, rec: object) => JSON.stringify({ schema_version: 1, id, stream: { kind: "session", id: "s" }, sequence: 1, recorded_at: 1792000062000000, record_type: "event", payload_type: "runtime.session.metadata", payload: { kind: "metadata", record: rec } });
const completed = (id: string, micros: number, usage: object, model: string | null = "muse-wonder-full-1.0") =>
  JSON.stringify({ schema_version: 1, id, stream: { kind: "session", id: "s" }, sequence: 2, recorded_at: micros, record_type: "event", payload_type: "runtime.session", payload: { kind: "run", run_id: "r", event: { kind: "model_completed", usage, duration_ms: 100, finish_reason: "stop", model } } });

describe("Muse history lines", () => {
  it("splits the cached part out of input so categories never overlap, and keeps Muse's total", () => {
    const st = newMuseState(), c = newCounters();
    expect(parseMuseLine(meta("m1", { workspace_root: "F:\\Code\\photo-archive", model_id: "muse-spark-1.3" }), st, c)).toBeNull();
    const r = parseMuseLine(completed("e1", 1792000000250500, { input_tokens: 81000, output_tokens: 200, cached_tokens: 80000, cache_read_tokens: 80000, cache_write_tokens: 0, reasoning_tokens: 60 }), st, c)!;
    expect(r).toMatchObject({ key: "muse:e1", tool: "muse", model: "muse-wonder-full-1.0", project: "F:\\Code\\photo-archive", input: 1000, cacheRead: 80000, cacheWrite: 0, output: 200 });
    expect(r.ts).toBe(1792000000250);
    expect(r.input + r.cacheRead! + r.cacheWrite! + r.output).toBe(81000 + 200);
  });

  it("a cache read without a write count leaves writes not reported, inside input", () => {
    const r = parseMuseLine(completed("e7", 1, { input_tokens: 500, output_tokens: 9, cache_read_tokens: 300 }), newMuseState(), newCounters())!;
    expect(r).toMatchObject({ input: 200, cacheRead: 300, cacheWrite: null, output: 9 });
    expect(r.inputUnsplit).toBeUndefined();
  });

  it("no cache fields gives inputUnsplit", () => {
    const r = parseMuseLine(completed("e4", 1, { input_tokens: 500, output_tokens: 9 }), newMuseState(), newCounters())!;
    expect(r).toMatchObject({ input: 500, cacheRead: null, cacheWrite: null, output: 9, inputUnsplit: true });
  });

  it("a cache write without a cache read is kept, with input unsplit", () => {
    const st = newMuseState(), c = newCounters();
    expect(parseMuseLine(completed("e5", 1, { input_tokens: 500, output_tokens: 9, cache_write_tokens: 40 }), st, c)).toMatchObject({ input: 460, cacheRead: null, cacheWrite: 40, output: 9, inputUnsplit: true });
    expect(parseMuseLine(completed("e6", 1, { input_tokens: 30, output_tokens: 9, cache_write_tokens: 40 }), st, c)).toMatchObject({ input: 0, cacheWrite: 30 });
  });

  it("falls back to the session's model, and counts broken lines without inventing records", () => {
    const st = newMuseState(), c = newCounters();
    parseMuseLine(meta("m1", { model_id: "muse-spark-1.3" }), st, c);
    expect(parseMuseLine(completed("e2", 1, { input_tokens: 10, output_tokens: 2 }, null), st, c)!.model).toBe("muse-spark-1.3");
    expect(parseMuseLine('{"payload_type":"runtime.session","payload":{"event":{"kind":"model_completed"', st, c)).toBeNull();
    expect(parseMuseLine(completed("e3", 1, { output_tokens: 2 }), st, c)).toBeNull();
    expect(c).toEqual({ malformed: 1, incomplete: 1 });
  });

  it("a subagent's responses belong to its parent session's project, each counted once", async () => {
    const home = tmp(), sess = join(home, "sessions", "2026", "10", "17", "abc"), sub = join(sess, "subagent", "kid");
    mkdirSync(sub, { recursive: true });
    writeFileSync(join(sess, "session.jsonl"), [meta("m1", { workspace_root: "/work/photo-archive" }), completed("e1", 1792000062000000, { input_tokens: 100, output_tokens: 5 })].join("\n") + "\n");
    writeFileSync(join(sub, "session.jsonl"), [meta("m2", { model_id: "muse-spark-1.3" }), completed("e2", 1792000063000000, { input_tokens: 50, output_tokens: 1 }), completed("e2", 1792000063000000, { input_tokens: 50, output_tokens: 1 })].join("\n") + "\n");
    writeFileSync(join(sess, "notes.jsonl"), completed("x", 1, { input_tokens: 1, output_tokens: 1 }) + "\n"); // not a session file
    const recs = mergedRecords((await scan(sourcesFor([{ path: join(home, "sessions"), kind: "muse", enabled: true }]), new HistoryDb())).cache);
    expect(recs.map((r) => [r.model, r.project, r.input + r.output])).toEqual([["muse-wonder-full-1.0", "/work/photo-archive", 105], ["muse-wonder-full-1.0", "/work/photo-archive", 51]]);
  });

  it("a live read of the parent session that brings its workspace moves the subagent's responses to that project", async () => {
    const home = tmp(), sess = join(home, "abc"), sub = join(sess, "subagent", "kid"), parent = join(sess, "session.jsonl");
    mkdirSync(sub, { recursive: true });
    writeFileSync(parent, completed("e1", 1792000062000000, { input_tokens: 100, output_tokens: 5 }) + "\n");
    writeFileSync(join(sub, "session.jsonl"), completed("e2", 1792000063000000, { input_tokens: 50, output_tokens: 1 }) + "\n");
    const sources = sourcesFor([{ path: home, kind: "muse", enabled: true }]);
    const before = (await scan(sources, new HistoryDb())).cache;
    before.change();
    appendFileSync(parent, meta("m1", { workspace_root: "/work/photo-archive" }) + "\n");
    const after = (await scan(sources, before, undefined, { quick: true, paths: [{ path: parent, tool: "muse" }] })).cache;
    expect(after.change()).toEqual({ added: [], changed: [[keyId("muse:e2"), expect.objectContaining({ project: "/work/photo-archive" })]], removed: [] });
  });

  it("a read that brings many Muse sessions stays in step with the size of the history", () => {
    const rec = (key: string, tool: ToolId, project: string | null, ts: number): KeyedRecord => ({ key, ts, tool, model: "m", project, input: 1, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: 1 });
    const entry = (tool: ToolId, workspace: string | null = null): FileEntry => ({ tool, size: 1, mtimeMs: 1, ino: 1, offset: 1, prefixHash: "", skipped: 0, muse: tool === "muse" ? { workspace, model: null } : undefined });
    const db = new HistoryDb();
    for (let i = 0; i < 1440; i++) db.put(join("claude", `p${i % 50}`, `s${i}.jsonl`), entry("claude"), Array.from({ length: 10 }, (_, j) => rec(`claude:${i}:${j}`, "claude", "/p", i * 10 + j)));
    db.change();
    const ms = (f: () => void) => { const t = performance.now(); f(); return performance.now() - t; };
    const changed = ms(() => {
      for (let i = 0; i < 400; i++) {
        db.put(join("muse", `s${i}`, "session.jsonl"), entry("muse", "/p"), [rec(`muse:p${i}`, "muse", "/p", i)]);
        db.put(join("muse", `s${i}`, "subagent", "k", "session.jsonl"), entry("muse"), [rec(`muse:k${i}`, "muse", null, i)]);
      }
      expect(db.change().added.map(([, r]) => r.project)).toEqual(Array(800).fill("/p"));
    });
    const whole = Math.min(...[1, 2, 3].map(() => ms(() => db.merged())));
    expect(changed, `800 files ${changed.toFixed(1)} ms, whole merge ${whole.toFixed(1)} ms`).toBeLessThan(5 * whole + 200);
  });
});

describe("folder choice", () => {
  it("reads only enabled history folders", () => {
    const s = sourcesFor([{ path: "/a", kind: "claude", enabled: true }, { path: "/b", kind: "codex", enabled: false }]);
    expect(s.map((x) => [x.tool, x.dir])).toEqual([["claude", "/a"]]);
    expect(sourcesFor([])).toEqual([]);
  });

  it("offers Orca's own Codex homes, shared and per account", () => {
    const d = tmp(), keep = { APPDATA: process.env.APPDATA, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, HOME: process.env.HOME };
    // A Mac keeps app data under the home folder's Library, not in APPDATA or XDG_CONFIG_HOME.
    const data = process.platform === "darwin" ? join(d, "Library", "Application Support") : d;
    mkdirSync(join(data, "orca", "codex-accounts", "acc1", "home", "sessions"), { recursive: true });
    process.env.APPDATA = process.env.XDG_CONFIG_HOME = d;
    if (process.platform === "darwin") process.env.HOME = d;
    try {
      expect(historyDirs("codex")).toEqual(expect.arrayContaining([join(data, "orca", "codex-runtime-home", "home", "sessions"), join(data, "orca", "codex-accounts", "acc1", "home", "sessions")]));
    } finally { Object.assign(process.env, keep); }
  });
});

describe("dashboards from disk", () => {
  it("keeps well-formed dashboards and drops broken parts instead of failing", () => {
    const d = defaultDashboard();
    const out = cleanDashboards([d, { id: d.id, name: "dupe" }, { id: "x", name: "  " }, { id: "y", name: "Mine", range: "1y", scope: { tools: ["claude", "gpt"], models: [1, "m"] }, elements: [{ id: "e", kind: "flow", group: "project", measure: "cost" }, { id: "f", kind: "pie" }] }, "junk"]);
    expect(out.map((x) => x.name)).toEqual(["Overview", "Mine"]);
    expect(out[1]).toMatchObject({ range: "7d", scope: { tools: ["claude"], models: ["m"], projects: [] } });
    expect(out[1].elements).toEqual([{ id: "e", kind: "flow", w: 6, h: 2, x: 0, y: 0, range: "7d", wide: false, group: "model", measure: "cost", pinned: null, hideNames: false, tool: null, title: null, cells: "layers", avg: "week", keepWidth: false }]);
    expect(cleanDashboards("nope")).toEqual([]);
  });
});

describe("project spelling", () => {
  it("one Windows folder is one project, however a tool spelled it", async () => {
    const { normalizeProject } = await import("../src/main/history/scan");
    expect(normalizeProject("f:/Code/tools/x/")).toBe(String.raw`F:\Code\tools\x`);
    expect(normalizeProject(String.raw`F:\Code\tools\x`)).toBe(String.raw`F:\Code\tools\x`);
    expect(normalizeProject("C:\\")).toBe("C:\\");
    expect(normalizeProject("/home/user/x/")).toBe("/home/user/x");
    expect(normalizeProject("/")).toBe("/");
    expect(normalizeProject(null)).toBeNull();
  });
});
