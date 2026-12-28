import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HistoryDb } from "../src/main/history/db";
import { scan, type Source } from "../src/main/history/scan";
import { emptyScope, type GroupDim, type Scope } from "../src/shared/dashboards";
import { select, series, totals } from "../src/shared/dashdata";
import { priceLookup } from "../src/shared/pricing";
import { OTHER, RANGES, UNATTRIBUTED } from "../src/shared/query";
import type { DashRange, PriceTable, UsageRecord } from "../src/shared/types";
import { mergedRecords } from "./merged";

// The verification oracle (scripts/verify/oracle.py) must agree with the app's own reader, merge,
// period, pricing and dashboard data code on fixtures inside its declared domain, and refuse the rest.
const ROOT = join(__dirname, "..");
// Windows installs Python as `python`.
const PY = process.platform === "win32" ? "python" : "python3";
const hasPython = spawnSync(PY, ["--version"]).status === 0;
const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "toolstat-oracle-")); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
// Python on Windows misreads an IANA name in TZ, so there both sides use the machine's own time zone.
const TZ_ENV = process.platform === "win32" ? {} : { TZ: "Asia/Tokyo" };
beforeAll(() => { Object.assign(process.env, TZ_ENV); });

const MUSE = ".local/share/muse/sessions";
const sources = (home: string): Source[] => [
  { tool: "claude", dir: join(home, ".claude/projects"), match: (n) => n.endsWith(".jsonl") },
  { tool: "codex", dir: join(home, ".codex/sessions"), match: (n) => n.startsWith("rollout-") && n.endsWith(".jsonl") },
  { tool: "muse", dir: join(home, MUSE), match: (n) => n === "session.jsonl" },
];
const appRecords = async (home: string) => mergedRecords((await scan(sources(home), new HistoryDb())).cache);
const oracle = (home: string, now: string, extra: string[] = []) =>
  spawnSync(PY, ["-I", join(ROOT, "scripts/verify/oracle.py"), home, "--now", now, "--json", ...extra], { encoding: "utf8", env: { ...process.env, ...TZ_ENV } });
const gen = (dest: string, now: string) => {
  const r = spawnSync(PY, ["-I", join(ROOT, "scripts/measure/gen-history.py"), dest, "--scale", "0.004", "--muse", "0.1", "--now", now], { encoding: "utf8" });
  expect(r.status, r.stderr).toBe(0);
};
const withPrices = (home: string, table: PriceTable) => { mkdirSync(join(home, ".config/Toolstat"), { recursive: true }); writeFileSync(join(home, ".config/Toolstat/prices.json"), JSON.stringify(table)); };
const bundled = (): PriceTable => JSON.parse(readFileSync(join(ROOT, "resources/prices-bundled.json"), "utf8"));
const scopeArgs = (s: Scope) => [...s.tools.flatMap((t) => ["--tool", t]), ...s.models.flatMap((m) => ["--model", m]), ...s.projects.flatMap((p) => ["--project", p])];

function agree(w: any, recs: UsageRecord[], table: PriceTable, scope: Scope, range: DashRange, now: number, limit = 6) {
  const price = priceLookup(table);
  const { P, cur, prev } = select(recs, scope, range, now);
  expect([w.start, w.end], range).toEqual([P.start, P.end]);
  expect(w.buckets, range).toEqual(P.buckets.map((b) => b.t));
  for (const [got, want] of [[w.totals, totals(cur, price)], [w.previous, totals(prev, price)]]) {
    expect({ ...got, cost: 0 }, range).toEqual({ ...want, cost: 0 });
    expect(got.cost, range).toBeCloseTo(want.cost, 9);
  }
  for (const g of ["model", "tool", "project"] as GroupDim[]) {
    for (const m of ["total", "output"] as const) {
      const counts = series(cur, P, g, m, price, limit);
      expect(w.series[g][m], `${range} ${g} ${m}`).toEqual({ keys: counts.keys, vals: counts.vals, unpriced: counts.unpriced });
    }
    const money = series(cur, P, g, "cost", price, limit);
    expect(w.series[g].cost.keys, `${range} ${g} cost`).toEqual(money.keys);
    expect(w.series[g].cost.unpriced, `${range} ${g} cost unpriced`).toEqual(money.unpriced);
    w.series[g].cost.vals.forEach((row: (number | null)[], i: number) => row.forEach((v, b) => {
      const want = money.vals[i][b];
      if (v == null || want == null) expect(v, `${range} ${g} cost`).toBe(want);
      else expect(v).toBeCloseTo(want, 9);
    }));
  }
}

describe.skipIf(!hasPython)("verification oracle", { timeout: 30_000 }, () => {
  it("agrees with the app on a generated Claude, Codex and Muse fixture: records, buckets, totals, previous period and series", async () => {
    const home = tmp();
    gen(join(home, "fx"), "2026-10-19T15:00:00Z");
    for (const d of [".claude", ".codex", ".local"]) cpSync(join(home, "fx", d), join(home, d), { recursive: true });
    const table = bundled();
    withPrices(home, table);
    const nowIso = "2026-10-20T01:00:00+09:00", now = Date.parse(nowIso);
    const recs = await appRecords(home);
    expect(new Set(recs.map((r) => r.tool))).toEqual(new Set(["claude", "codex", "muse"]));
    const ranges = Object.keys(RANGES) as DashRange[];
    const o = oracle(home, nowIso, ["--range", ranges.join(",")]);
    expect(o.status, o.stderr).toBe(0);
    const out = JSON.parse(o.stdout);
    expect(out.records).toBe(recs.length);
    ranges.forEach((range, i) => agree(out.windows[i], recs, table, emptyScope(), range, now));
  });

  it("refuses history copied over a retained fixture (regenerated files repeat response ids with new times)", async () => {
    const home = tmp();
    gen(join(home, "a"), "2026-10-19T13:00:00Z");
    gen(join(home, "b"), "2026-10-19T15:00:00Z");
    for (const fx of ["a", "b"]) for (const d of [".claude", ".codex"]) cpSync(join(home, fx, d), join(home, d), { recursive: true });
    withPrices(home, bundled());
    const { cache } = await scan(sources(home), new HistoryDb());
    const lines = Object.keys(cache.files).reduce((s, f) => s + cache.recordsIn(f).length, 0);
    const merged = (await appRecords(home)).length;
    expect(merged).toBeLessThan(lines); // the app drops repeated ids, so a plain line count overstates
    const o = oracle(home, "2026-10-20T01:00:00+09:00");
    expect(o.status).toBe(2);
    expect(o.stderr).toMatch(/outside the supported input domain/);
  });

  it("keeps the largest Claude copy, prices one-hour cache writes, leaves unsplit Codex input unpriced, keeps Unattributed", async () => {
    const home = tmp();
    const p = join(home, ".claude/projects/x"); mkdirSync(p, { recursive: true });
    const a = (o: object) => JSON.stringify({ type: "assistant", timestamp: "2026-10-19T08:00:00Z", requestId: "r1", uuid: "u", ...o });
    const usage = (out: number, cw = 0, cw1h = 0) => ({ input_tokens: 1, output_tokens: out, cache_read_input_tokens: 0, cache_creation_input_tokens: cw, cache_creation: { ephemeral_1h_input_tokens: cw1h } });
    writeFileSync(join(p, "s.jsonl"), [
      a({ cwd: "/synthetic/one", message: { id: "m1", model: "m", usage: usage(3) } }), // earlier partial copy of m1
      a({ cwd: "/synthetic/one", message: { id: "m1", model: "m", usage: usage(8) } }), // final copy: kept; cost 1 + 8 = 9
      a({ requestId: "r2", message: { id: "m2", model: "m", usage: usage(2, 10, 10) } }), // no cwd: Unattributed; ten one-hour cache-write tokens at 3: 1 + 2 + 30 = 33
    ].join("\n") + "\n");
    const c = join(home, ".codex/sessions/2026/10/19"); mkdirSync(c, { recursive: true });
    writeFileSync(join(c, "rollout-2026-10-19T08-00-00-s.jsonl"), [
      JSON.stringify({ type: "session_meta", timestamp: "2026-10-19T08:00:00Z", payload: { id: "s", cwd: "/synthetic/two" } }),
      JSON.stringify({ type: "token_usage_record", timestamp: "2026-10-19T08:01:00Z", payload: { turn_id: "t1", response_id: "x1", usage: { input_tokens: 5, output_tokens: 1 } } }),
      JSON.stringify({ type: "turn_context", timestamp: "2026-10-19T08:01:00Z", payload: { turn_id: "t1", model: "m", cwd: "/synthetic/three" } }),
    ].join("\n") + "\n");
    const s = join(home, MUSE, "2026/10/19/sess"); mkdirSync(s, { recursive: true });
    const ev = (seq: number, type: string, payload: object) => JSON.stringify({ id: `ev${seq}`, sequence: seq, recorded_at: Date.parse("2026-10-19T08:02:00Z") * 1000 + seq, payload_type: type, payload });
    writeFileSync(join(s, "session.jsonl"), [
      ev(0, "runtime.session.metadata", { kind: "metadata", record: { workspace_root: "/synthetic/four", model_id: "muse-x" } }),
      ev(1, "runtime.session", { kind: "run", event: { kind: "model_completed", usage: { input_tokens: 100, output_tokens: 7, cache_read_tokens: 60, cache_write_tokens: 50 } } }),
    ].join("\n") + "\n");
    const table: PriceTable = { fetchedAt: "2026-10-19", source: "bundled", lastError: null, models: { m: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1, cacheWrite1h: 3 } } };
    withPrices(home, table);
    const recs = await appRecords(home);
    const nowIso = "2026-10-19T18:00:00+09:00";
    const o = oracle(home, nowIso, ["--range", "7d"]);
    expect(o.status, o.stderr).toBe(0);
    const w = JSON.parse(o.stdout).windows[0];
    agree(w, recs, table, emptyScope(), "7d", Date.parse(nowIso));
    expect(w.totals.responses).toBe(4); // m1 once, m2, the Codex response, the Muse response
    expect(w.totals.cost).toBe(9 + 33); // the Codex record has no cached figure and Muse has no price: both unpriced
    expect(w.totals.unpriced).toBe(2);
    expect(w.totals.tokens).toBe(9 + 13 + 6 + 107);
    const byProject = Object.fromEntries(w.series.project.total.keys.map((k: string, i: number) => [k, w.series.project.total.vals[i].reduce((x: number, y: number) => x + y, 0)]));
    expect(byProject).toEqual({ "/synthetic/one": 9, [UNATTRIBUTED]: 13, "/synthetic/three": 6, "/synthetic/four": 107 }); // turn context later in the file wins
    expect(recs.find((r) => r.tool === "muse")).toMatchObject({ input: 0, cacheRead: 60, cacheWrite: 40, output: 7, model: "muse-x" });
  });

  it("leaves a Muse response without a cache-read figure unpriced and its cache read not reported, even when its model has a price", async () => {
    const home = tmp();
    const s = join(home, MUSE, "2026/10/19/sess"); mkdirSync(s, { recursive: true });
    const ev = (seq: number, type: string, payload: object) => JSON.stringify({ id: `ev${seq}`, sequence: seq, recorded_at: Date.parse("2026-10-19T08:02:00Z") * 1000 + seq, payload_type: type, payload });
    const done = (seq: number, usage: object) => ev(seq, "runtime.session", { kind: "run", event: { kind: "model_completed", usage } });
    writeFileSync(join(s, "session.jsonl"), [
      ev(0, "runtime.session.metadata", { kind: "metadata", record: { workspace_root: "/synthetic/m", model_id: "m" } }),
      done(1, { input_tokens: 100, output_tokens: 7 }), // no cache fields
      done(2, { input_tokens: 50, output_tokens: 5, cache_read_tokens: 20 }), // priced: 30 + 20 + 5
      done(3, { input_tokens: 40, output_tokens: 4, cache_write_tokens: 10 }), // a cache write but no cache read
    ].join("\n") + "\n");
    const table: PriceTable = { fetchedAt: "2026-10-19", source: "bundled", lastError: null, models: { m: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1, cacheWrite1h: 1 } } };
    withPrices(home, table);
    const recs = await appRecords(home);
    const nowIso = "2026-10-19T18:00:00+09:00";
    const o = oracle(home, nowIso, ["--range", "7d"]);
    expect(o.status, o.stderr).toBe(0);
    const w = JSON.parse(o.stdout).windows[0];
    agree(w, recs, table, emptyScope(), "7d", Date.parse(nowIso));
    expect(w.totals).toMatchObject({ responses: 3, unpriced: 2, cost: 55, cacheRead: 20, tokens: 107 + 55 + 44 });
  });

  it("agrees on folding into Other and on tool, model and project scopes", async () => {
    const home = tmp();
    const p = join(home, ".claude/projects/x"); mkdirSync(p, { recursive: true });
    const lines: string[] = [];
    for (let i = 0; i < 14; i++) for (let j = 0; j <= i % 3; j++) {
      const cwd = i === 13 ? undefined : i % 5 === 0 ? `/synthetic/client-${i}/app` : `/synthetic/p${String(i).padStart(2, "0")}`;
      lines.push(JSON.stringify({ type: "assistant", timestamp: `2026-10-${String(12 + (i % 7)).padStart(2, "0")}T0${j}:${String(i).padStart(2, "0")}:00Z`, requestId: `r${i}-${j}`, ...(cwd ? { cwd } : {}),
        message: { id: `m${i}-${j}`, model: i % 2 ? "m" : "n", usage: { input_tokens: 100 + i * 37, output_tokens: 10 + ((i * 53) % 90), cache_read_input_tokens: i * 11, cache_creation_input_tokens: 0 } } }));
    }
    writeFileSync(join(p, "s.jsonl"), lines.join("\n") + "\n");
    const table: PriceTable = { fetchedAt: "2026-10-19", source: "bundled", lastError: null, models: { m: { input: 2, output: 5, cacheRead: 1, cacheWrite: 1, cacheWrite1h: 1 }, n: { input: 1, output: 3, cacheRead: 1, cacheWrite: 1, cacheWrite1h: 1 } } };
    withPrices(home, table);
    const recs = await appRecords(home);
    const nowIso = "2026-10-19T18:00:00+09:00", now = Date.parse(nowIso);
    const scopes: Scope[] = [emptyScope(), { ...emptyScope(), models: ["m"] }, { tools: ["claude"], models: [], projects: ["/synthetic/p01", UNATTRIBUTED] }];
    for (const scope of scopes) for (const limit of [3, 6]) {
      const o = oracle(home, nowIso, ["--range", "7d", "--limit", String(limit), ...scopeArgs(scope)]);
      expect(o.status, o.stderr).toBe(0);
      agree(JSON.parse(o.stdout).windows[0], recs, table, scope, "7d", now, limit);
    }
    const o = oracle(home, nowIso, ["--range", "7d", "--limit", "3"]);
    expect(JSON.parse(o.stdout).windows[0].series.project.total.keys).toHaveLength(4); // three projects and Other
    expect(new Set(recs.map((r) => r.project)).size).toBe(14); // 13 folders + Unattributed
  });

  it("counts unpriced responses apart from a measured zero and an empty selection", async () => {
    const home = tmp();
    const c = join(home, ".codex/sessions/2026/10/19"); mkdirSync(c, { recursive: true });
    // Twelve projects whose only records lack the cached-input figure: their cost is unpriced.
    const rows = [JSON.stringify({ type: "session_meta", timestamp: "2026-10-19T08:00:00Z", payload: { id: "s", cwd: "/synthetic/x" } })];
    for (let i = 0; i < 12; i++) {
      rows.push(JSON.stringify({ type: "turn_context", timestamp: "2026-10-19T08:00:00Z", payload: { turn_id: `t${i}`, model: "m", cwd: `/synthetic/u${String(i).padStart(2, "0")}` } }));
      rows.push(JSON.stringify({ type: "token_usage_record", timestamp: `2026-10-19T08:${String(i).padStart(2, "0")}:00Z`, payload: { turn_id: `t${i}`, response_id: `x${i}`, usage: { input_tokens: 10 + i, output_tokens: 1 } } }));
    }
    writeFileSync(join(c, "rollout-2026-10-19T08-00-00-s.jsonl"), rows.join("\n") + "\n");
    const p = join(home, ".claude/projects/z"); mkdirSync(p, { recursive: true });
    // One priced response with zero tokens: a measured $0.
    writeFileSync(join(p, "z.jsonl"), JSON.stringify({ type: "assistant", timestamp: "2026-10-19T09:00:00Z", requestId: "rz", cwd: "/synthetic/zero", message: { id: "mz", model: "m", usage: { input_tokens: 0, output_tokens: 0 } } }) + "\n");
    const table: PriceTable = { fetchedAt: "2026-10-19", source: "bundled", lastError: null, models: { m: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1, cacheWrite1h: 1 } } };
    withPrices(home, table);
    const recs = await appRecords(home);
    const nowIso = "2026-10-19T18:00:00+09:00", now = Date.parse(nowIso);
    const run = (scope: Scope) => { const o = oracle(home, nowIso, ["--range", "7d", ...scopeArgs(scope)]); expect(o.status, o.stderr).toBe(0); const w = JSON.parse(o.stdout).windows[0]; agree(w, recs, table, scope, "7d", now); return w; };
    expect(run({ ...emptyScope(), tools: ["codex"] }).totals).toMatchObject({ cost: 0, unpriced: 12, responses: 12 });
    expect(run({ ...emptyScope(), tools: ["claude"] }).totals).toMatchObject({ cost: 0, unpriced: 0, responses: 1 });
    expect(run({ ...emptyScope(), models: ["nothing-recorded"] }).totals).toMatchObject({ cost: 0, unpriced: 0, responses: 0 });
    const w = run(emptyScope());
    expect(w.previous.responses).toBe(0);
    const cost = w.series.project.cost;
    expect(cost.keys[0], "a measured $0 ranks above the twelve unpriced projects").toBe("/synthetic/zero");
    const u = cost.keys.indexOf("/synthetic/u00"), other = cost.keys.indexOf(OTHER);
    expect(cost.vals[u].filter((v: number | null) => v === null)).toHaveLength(1);
    expect(cost.unpriced[u].reduce((a: number, b: number) => a + b, 0)).toBe(1);
    expect(cost.unpriced[other].reduce((a: number, b: number) => a + b, 0), "u05 to u11 folded into Other").toBe(7);
  });

  it("refuses token counts the app would skip or blank, before printing any figure", () => {
    for (const usage of ['{"input_tokens":-1,"output_tokens":1}', '{"input_tokens":1}', '{"input_tokens":"5","output_tokens":1}', '{"input_tokens":NaN,"output_tokens":1}', '{"input_tokens":1,"output_tokens":1,"cache_read_input_tokens":-3}']) {
      const home = tmp();
      const p = join(home, ".claude/projects/z"); mkdirSync(p, { recursive: true });
      writeFileSync(join(p, "z.jsonl"), `{"type":"assistant","timestamp":"2026-10-19T09:00:00Z","requestId":"r","cwd":"/synthetic/z","message":{"id":"m1","model":"m","usage":${usage}}}\n`);
      withPrices(home, bundled());
      const o = oracle(home, "2026-10-19T18:00:00+09:00");
      expect(o.status, usage).toBe(2);
      expect(o.stdout).toBe("");
      expect(o.stderr).toMatch(/outside the supported input domain/);
    }
  });
});
