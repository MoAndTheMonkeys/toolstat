// Dashboard data: every chart conserves the measure it draws, folds the tail into "Other" without losing it,
// and keeps unpriced cost unknown rather than zero.
import { beforeAll, describe, expect, it } from "vitest";
import { defaultDashboard, emptyScope } from "../src/shared/dashboards";
import { duel, duelView, facets, flow, foldParts, heat, parts, projectColors, rank, scopeOf, seenIn, select, selector, selectShared, series, table, totals } from "../src/shared/dashdata";
import { fmtDayShort, OTHER, totalOf } from "../src/shared/query";
import { costOf } from "../src/shared/pricing";
import { fromWire, type Keyed } from "../src/shared/wire";
import type { ModelPrice, UsageRecord } from "../src/shared/types";

beforeAll(() => { process.env.TZ = "UTC"; });
const NOW = Date.parse("2026-10-20T12:00:00Z");
const P1: ModelPrice = { input: 1e-6, output: 2e-6, cacheRead: 1e-7, cacheWrite: 1e-6, cacheWrite1h: 2e-6 };
const price = (m: string) => (m === "free-model" ? null : P1);
const rec = (h: number, model: string, project: string | null, input: number, output: number, tool: UsageRecord["tool"] = "claude"): UsageRecord =>
  ({ ts: NOW - h * 3600e3, tool, model, project, input, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output });

const recs: UsageRecord[] = [
  rec(1, "a", "/p1", 100, 10), rec(2, "a", "/p2", 50, 5), rec(3, "b", "/p1", 30, 3, "codex"), rec(5, "c", null, 20, 2, "muse"),
  rec(30, "d", "/p3", 10, 1), rec(40, "free-model", "/p1", 5, 1), rec(24 * 8, "a", "/p1", 999, 9), // last one is outside 7d
];

describe("dashboard data", () => {
  it("selects the range and scope, and keeps the previous period apart", () => {
    const { cur, prev } = select(recs, emptyScope(), "7d", NOW);
    expect(cur).toHaveLength(6);
    expect(prev).toHaveLength(1);
    expect(select(recs, { tools: ["codex"], models: [], projects: [] }, "7d", NOW).cur.map((r) => r.model)).toEqual(["b"]);
    expect(select(recs, { tools: [], models: [], projects: ["__none"] }, "7d", NOW).cur.map((r) => r.model)).toEqual(["c"]);
    const d = defaultDashboard();
    const pinned = { ...d.elements[1], pinned: { tools: ["muse" as const], models: [], projects: [] } };
    expect(scopeOf(d, pinned).tools).toEqual(["muse"]);
    expect(scopeOf(d, d.elements[1])).toBe(d.scope);
  });

  it("totals count unpriced responses instead of pricing them at zero", () => {
    const t = totals(select(recs, emptyScope(), "7d", NOW).cur, price);
    expect(t.tokens).toBe(110 + 55 + 33 + 22 + 11 + 6);
    expect(t.unpriced).toBe(1);
    expect(t.cost).toBeCloseTo((100 + 50 + 30 + 20 + 10) * 1e-6 + (10 + 5 + 3 + 2 + 1) * 2e-6);
  });

  it("series, flow and heat conserve the total; the tail goes to Other", () => {
    const { cur, P } = select(recs, emptyScope(), "7d", NOW);
    const all = cur.reduce((s, r) => s + totalOf(r), 0);
    const s = series(cur, P, "model", "total", price, 2);
    expect(s.keys).toEqual(["a", "b", OTHER]);
    expect(s.vals.flat().reduce<number>((x, y) => x + (y ?? 0), 0)).toBe(all);
    expect(s.vals[0]).toHaveLength(P.buckets.length);
    const f = flow(cur, "total", price, 2);
    expect(f.total).toBe(all);
    expect(f.links.reduce((x, l) => x + l.value, 0)).toBe(all);
    expect(f.left.map((x) => x.key)).toEqual(["/p1", "/p2", OTHER]);
    const h = heat(cur, "total", price);
    expect(h.grid.flat().reduce<number>((x, y) => x + (y ?? 0), 0)).toBe(all);
    const hm = heat(cur, "total", price, "model", 1);
    expect(hm.keys).toEqual(["a", OTHER]);
    expect(hm.parts.flat(2).reduce<number>((x, y) => x + (y ?? 0), 0)).toBe(all);
    expect(rank(cur, "tool", "total", price, 5).keys).toEqual(["claude", "codex", "muse"]);
  });

  it("table rows share the total; a row keeps its priced cost and counts its unpriced responses", () => {
    const rows = table(select(recs, emptyScope(), "7d", NOW).cur, "project", price);
    expect(rows[0]).toMatchObject({ key: "/p1", responses: 3, unpriced: 1 });
    expect(rows[0].cost).toBeCloseTo((100 + 30) * 1e-6 + (10 + 3) * 2e-6);
    expect(rows.reduce((s, r) => s + r.share, 0)).toBeCloseTo(1);
    expect(rows.find((r) => r.key === "/p2")).toMatchObject({ unpriced: 0 });
    expect(rows.find((r) => r.key === "/p2")!.cost).toBeCloseTo(50e-6 + 5 * 2e-6);
    expect(table([rec(1, "free-model", "/x", 5, 1)], "project", price)[0]).toMatchObject({ cost: null, unpriced: 1 });
  });

  it("table cache read is not reported, never 0, when no response in the row reports it", () => {
    const unreported = (h: number, model: string, tool: UsageRecord["tool"]): UsageRecord => ({ ...rec(h, model, "/q", 10, 1, tool), cacheRead: null, cacheWrite: null, inputUnsplit: true });
    const rows = table([unreported(1, "muse-x", "muse"), unreported(2, "gpt", "codex"), { ...rec(3, "gpt", "/q", 10, 1, "codex"), cacheRead: 40 }], "model", price);
    expect(rows.find((r) => r.key === "muse-x")).toMatchObject({ cacheRead: null, cacheUnreported: 1 });
    expect(rows.find((r) => r.key === "gpt")).toMatchObject({ cacheRead: 40, cacheUnreported: 1 });
  });

  it("facets list what is in range, largest first", () => {
    const f = facets(recs, "24h", NOW);
    expect(f.models.map((x) => x.key)).toEqual(["a", "b", "c"]); // "d" is 30 hours old
  });
});

describe("unpriced cost", () => {
  const { cur, P } = select(recs, emptyScope(), "7d", NOW);
  const all = cur.reduce((s, r) => s + totalOf(r), 0);

  it("all unpriced is null", () => {
    const s = series(cur, P, "model", "cost", price, 6);
    const i = s.keys.indexOf("free-model");
    expect(i, "ranked after every priced model, not among them as $0").toBe(s.keys.length - 1);
    expect(s.vals[i].filter((v) => v === null)).toHaveLength(1);
    expect(s.vals[i].filter((v) => v !== null && v !== 0)).toHaveLength(0);
    expect(s.unpriced[i].reduce((a, b) => a + b, 0)).toBe(1);
    expect(s.unpriced[i][s.vals[i].indexOf(null)]).toBe(1);
    expect(parts(cur, "model", "cost", price, 6).find((p) => p.key === "free-model")).toEqual({ key: "free-model", value: null, unpriced: 1 });
    const h = heat(cur, "cost", price);
    expect(h.grid.flat().filter((v) => v === null)).toHaveLength(1);
    expect(h.unpriced.flat().reduce((a, b) => a + b, 0)).toBe(1);
    const f = flow(cur, "cost", price);
    expect(f.right.find((x) => x.key === "free-model"), "drawn as unpriced, not dropped").toEqual({ key: "free-model", value: 0, unpriced: 1 });
    expect(f.links.filter((l) => l.unpriced)).toEqual([{ from: "/p1", to: "free-model", value: 0, unpriced: 1 }]);
    expect(f.left.find((x) => x.key === "/p1")).toMatchObject({ unpriced: 1 });
    expect(f.unpriced).toBe(1);
    expect(f.total, "shares are of the priced total").toBeCloseTo(totals(cur, price).cost);
    const folded = flow(cur, "cost", price, 1);
    expect(folded.right.map((x) => x.key), "a wholly unpriced model keeps its name instead of folding into Other").toEqual(["a", OTHER, "free-model"]);
    expect(folded.right.find((x) => x.key === OTHER)).toMatchObject({ unpriced: 0 });
    expect(folded.links.find((l) => l.unpriced)).toMatchObject({ to: "free-model", unpriced: 1 });
    const big = [...cur, rec(1, "free-model", "/z", 1e6, 0)];
    expect(rank(big, "model", "total", price, 9).keys[0]).toBe("free-model");
    expect(rank(big, "model", "cost", price, 9).keys.at(-1)).toBe("free-model");
  });

  it("mixed bucket keeps the priced sum and the unpriced count", () => {
    const mixed = [...cur, rec(40, "a", "/p1", 100, 0)];
    const s = series(mixed, P, "project", "cost", price, 6);
    const i = s.keys.indexOf("/p1"), b = s.unpriced[i].findIndex((n) => n > 0);
    expect(s.unpriced[i][b]).toBe(1);
    expect(s.vals[i][b], "priced sum beside free-model in its hour").toBeCloseTo(100e-6);
    const h = heat(mixed, "cost", price, "project");
    const at = h.unpriced.flat().findIndex((n) => n > 0);
    expect(h.grid.flat()[at]).toBeCloseTo(100e-6);
    const folded = series(mixed, P, "model", "cost", price, 1);
    expect(folded.vals[folded.keys.indexOf(OTHER)][b], "free-model folded into Other with a priced model").toBeCloseTo(100e-6);
    expect(folded.unpriced[folded.keys.indexOf(OTHER)][b]).toBe(1);
  });

  it("token measures are unchanged", () => {
    for (const m of ["total", "output"] as const) {
      const s = series(cur, P, "model", m, price, 2);
      expect(s.vals.flat().every((v) => v !== null)).toBe(true);
      expect(s.unpriced.flat().every((n) => n === 0)).toBe(true);
    }
    expect(series(cur, P, "model", "total", price, 2).vals.flat().reduce<number>((a, v) => a + (v ?? 0), 0)).toBe(all);
    expect(parts(cur, "tool", "total", price, 6).map((p) => [p.key, p.unpriced])).toEqual([["claude", 0], ["codex", 0], ["muse", 0]]);
    expect(heat(cur, "total", price).grid.flat().every((v) => v !== null)).toBe(true);
  });
});

describe("selection panel lists", () => {
  it("models narrow to the selected tools and projects to the selected models; picks stay listed", () => {
    const f = facets(recs, "7d", NOW, { tools: ["claude"], models: ["a", "gone"], projects: [] });
    expect(f.tools.map((x) => x.key)).toEqual(["claude", "codex", "muse"]);
    expect(f.models.map((x) => x.key)).toEqual(["a", "d", "free-model", "gone"]);
    expect(f.projects.map((x) => x.key)).toEqual(["/p1", "/p2"]);
  });

  it("the table gives each row's median and 95th percentile response, leaving out Grok turns and Hermes sessions", () => {
    const sizes = Array.from({ length: 101 }, (_, i) => rec(1, "m", "/p", i + 1, 0));
    const rows = table([...sizes, rec(1, "m", "/p", 5e6, 10, "grok"), rec(1, "g", "/p", 9e6, 10, "hermes")], "model", price);
    expect(rows.find((r) => r.key === "m")).toMatchObject({ typical: 51, large: 96, responses: 102 });
    expect(rows.find((r) => r.key === "g")).toMatchObject({ typical: null, large: null });
  });

  it("the table's cache share is cache reads over all input, among responses that report both", () => {
    const rows = table([{ ...rec(1, "a", "/p", 25, 5), cacheRead: 75 }, { ...rec(1, "a", "/p", 100, 5), cacheRead: 100 }, { ...rec(1, "a", "/p", 900, 5), cacheRead: null, inputUnsplit: true }, { ...rec(1, "b", "/p", 9, 5), cacheRead: null }], "model", price);
    expect(rows.find((r) => r.key === "a")).toMatchObject({ cacheRead: 175, cacheShare: 175 / 300, cacheUnreported: 1 });
    expect(rows.find((r) => r.key === "b")).toMatchObject({ cacheRead: null, cacheShare: null });
  });

  it("a ranking folded to fewer rows keeps its sum, its unpriced count and how many it folds", () => {
    const { cur } = select(recs, emptyScope(), "7d", NOW), all = parts(cur, "model", "cost", price, Infinity), sum = (p: typeof all) => p.reduce((a, x) => a + (x.value ?? 0), 0);
    const two = foldParts(all, 2);
    expect(two.map((p) => p.key)).toEqual(["a", OTHER]);
    expect(two[1]).toMatchObject({ unpriced: 1, members: all.length - 1 });
    expect(sum(two)).toBeCloseTo(sum(all), 12);
    expect(foldParts(all, all.length)).toBe(all);
    expect(foldParts(parts(cur, "model", "total", price, 3), 2)[1].members, "an Other already folded counts its own members").toBe(4);
  });

  it("says how many projects Other folds together, and lists every one when asked", () => {
    const { cur } = select(recs, emptyScope(), "7d", NOW);
    const top = parts(cur, "project", "total", price, 2);
    expect(top.map((p) => p.key)).toEqual(["/p1", "/p2", OTHER]);
    expect(top[2].members).toBe(2);
    const all = parts(cur, "project", "total", price, Infinity);
    expect(all.map((p) => p.key).sort()).toEqual(["/p1", "/p2", "/p3", "__none"].sort());
    expect(all.reduce((a, p) => a + (p.value ?? 0), 0)).toBe(top.reduce((a, p) => a + (p.value ?? 0), 0));
  });

  it("counts only projects with usage in Other", () => {
    const zero = [rec(1, "a", "/big", 100, 10), rec(1, "a", "/mid", 50, 5), { ...rec(1, "a", "/none", 0, 0) }];
    const top = parts(zero, "project", "total", price, 1);
    expect(top.map((p) => p.key)).toEqual(["/big", OTHER]);
    expect(top[1].members).toBe(1);
    expect(parts(zero, "project", "total", price, Infinity).map((p) => p.key)).toEqual(["/big", "/mid"]);
  });
});

describe("head to head", () => {
  // A record `d` local days before NOW's day, at 10:00 (NOW is 12:00 UTC).
  const day = (d: number, model: string, tool: UsageRecord["tool"], input: number, project: string | null = "/p"): UsageRecord =>
    ({ ...rec(0, model, project, input, 0, tool), ts: Date.parse("2026-10-20T10:00:00Z") - d * 864e5 });
  const s = emptyScope();
  const run = (r: UsageRecord[], range: Parameters<typeof duel>[2], g: Parameters<typeof duel>[4] = "tool", m: Parameters<typeof duel>[5] = "total", limit = Infinity) => duel(r, s, range, NOW, g, m, price, limit);

  // Muse holds under a tenth of the tokens, so its later start leaves the others compared.
  const three = [day(2, "a", "claude", 300), day(2, "b", "codex", 100), day(2, "c", "muse", 100), day(0, "b", "codex", 150), day(0, "a", "claude", 1350), day(3, "a", "claude", 100), day(3, "free-model", "codex", 100)];

  it("draws every tool as its own line, each a share of the day's total", () => {
    const d = run(three, "7d")!;
    expect(d.keys).toEqual(["claude", "codex", "muse"]);
    expect(d.P.buckets).toHaveLength(7);
    const { share } = duelView(d);
    expect(share[0]).toEqual([null, null, null, 0.5, 0.6, null, 0.9]);
    expect(share[1]).toEqual([null, null, null, 0.5, 0.2, null, 0.1]);
    expect(share[2], "Muse history starts a day later: no share before it, then a measured zero on a day others worked").toEqual([null, null, null, null, 0.2, null, 0]);
    expect(run([...three, day(0, "a", "claude", 5)], "24h")!.P.buckets.length, "hourly within a single day").toBe(24);
  });

  it("has a gap, not 0%, on a day nothing was recorded, and where a line has only unpriced responses", () => {
    const { share } = duelView(run(three, "7d")!);
    expect(share.map((row) => row[5])).toEqual([null, null, null]);
    const cost = run(three, "7d", "tool", "cost")!;
    const c = duelView(cost).share;
    expect(c[cost.keys.indexOf("codex")][3], "only an unpriced response that day").toBeNull();
    expect(c[cost.keys.indexOf("claude")][3], "share of the priced part").toBe(1);
    const muse = run([...three, day(1, "free-model", "kimi", 50)], "7d", "tool", "cost")!;
    expect(muse.unpriced, "a line with nothing priced is named, and has no share").toEqual(["kimi"]);
    expect(duelView(muse).share[muse.keys.indexOf("kimi")].every((v) => v === null)).toBe(true);
  });

  it("returns null with fewer than two named lines", () => {
    expect(run([day(1, "a", "claude", 10)], "7d")).toBeNull();
    expect(run([day(1, "a", "claude", 10, null), day(1, "a", "claude", 10, "/x")], "7d", "project"), "unattributed alone is not a second line").toBeNull();
    expect(run([day(1, "a", "claude", 10), day(9, "b", "codex", 10)], "7d"), "a tool with no usage in the range is not a line").toBeNull();
  });

  it("keeps the largest models and folds the rest into Other, so the shares still add up to the whole", () => {
    const r = [day(1, "m1", "claude", 500), day(1, "m2", "claude", 300), day(1, "m3", "muse", 150), day(1, "m4", "muse", 50), day(4, "m4", "muse", 100), day(4, "m1", "claude", 100)];
    const d = run(r, "7d", "model", "total", 2)!;
    expect(d.keys).toEqual(["m1", "m2", OTHER]);
    const { share } = duelView(d);
    expect(share.map((row) => row[5])).toEqual([0.5, 0.3, 0.2]);
    expect(share.map((row) => row[2]), "Other's history starts with its earliest member").toEqual([0.5, null, 0.5]);
    expect(run(r, "7d", "model", "total", 6)!.keys).toEqual(["m1", "m2", "m3", "m4"]);
  });

  it("keeps a line with records but no output, at 0%", () => {
    const d = run([day(1, "a", "claude", 100), { ...day(1, "b", "codex", 100), output: 20 }], "7d", "tool", "output")!;
    expect(d.keys).toEqual(["codex", "claude"]);
    expect(duelView(d).share.map((sh) => sh[5])).toEqual([1, 0]);
  });

  it("leaves out a line, and its models' marks, when its records carry no tokens", () => {
    expect(run([day(1, "a", "claude", 100), day(1, "b", "codex", 0)], "7d")).toBeNull();
    const d = run([day(2, "a", "claude", 200), day(2, "m", "muse", 100), day(10, "b", "codex", 0), day(6, "y", "codex", 0), day(1, "z", "codex", 0)], "7d")!;
    expect(d.keys).toEqual(["claude", "muse"]);
    expect(d.marks).toEqual([]);
  });

  it("recomputes the shares among the lines left when one is hidden", () => {
    const d = run(three, "7d")!;
    const v = duelView(d, new Set(["claude"]));
    expect(v.share[0].every((x) => x === null)).toBe(true);
    expect(v.share[1][4]).toBe(0.5);
    expect(v.share[2][4]).toBe(0.5);
    expect(duelView(d, new Set(["claude"]), "week").share.map((row) => row[6]), "both over the same week's total").toEqual([null, 350 / 450, 100 / 450]);
  });

  // Claude moves from opus-4 to opus-5 twelve days ago and triples; Codex starts on gpt-5 twenty days ago and moves to gpt-6 three days ago.
  const hist: UsageRecord[] = [];
  for (let d = 40; d >= 0; d--) hist.push(day(d, d >= 13 ? "opus-4" : "opus-5", "claude", d >= 13 ? 100 : 300));
  for (let d = 20; d >= 0; d--) hist.push(day(d, d >= 4 ? "gpt-5" : "gpt-6", "codex", 100));
  hist.push(day(5, "<synthetic>", "claude", 0), day(30, "k2", "kimi", 1));

  it("marks a model first used mid-range, but not one on its tool's first day of history", () => {
    const d = run(hist, "30d")!;
    expect(d.keys, "Kimi has no usage in the range").toEqual(["claude", "codex"]);
    expect(d.marks.map((k) => [k.model, k.tool, k.bucket])).toEqual([["opus-5", "claude", 17], ["gpt-6", "codex", 26]]);
    expect(fmtDayShort(d.marks[0].t)).toBe("Oct 8");
    expect(run(hist, "30d", "project")?.marks.map((k) => k.model) ?? null, "one project: nothing to compare").toBeNull();
  });

  it("gives no mark to a model under 5% of its tool, and no share to any line before a large tool's history", () => {
    const d = run([...hist, day(2, "helper", "claude", 50)], "30d")!;
    expect(d.marks.map((k) => k.model)).toEqual(["opus-5", "gpt-6"]);
    expect(d.since?.tool, "Codex holds over a tenth of the tokens").toBe("codex");
    const { share } = duelView(d);
    expect(share.every((row) => row.slice(0, 9).every((v) => v === null)), "Codex history starts 20 days ago: Claude Code alone is not 100%").toBe(true);
    expect([share[0][9], share[1][9]]).toEqual([0.5, 0.5]);
  });

  it("makes each line's share from the records themselves", () => {
    const r = [...hist.filter((x) => x.tool !== "kimi"), day(6, "m", "muse", 40), day(1, "m", "muse", 70)];
    const on = (tool: string, lo: number, hi: number) => r.filter((x) => x.tool === tool && x.ts >= lo && x.ts < hi).reduce((a, x) => a + totalOf(x), 0);
    const tools = ["claude", "codex", "muse"];
    const start = tools.map((t) => Math.min(...r.filter((x) => x.tool === t).map((x) => x.ts)));
    for (const range of ["30d", "90d"] as const) {
      const d = run(r, range)!, v = duelView(d), n = d.t.length - d.lead, from = d.t.slice(d.lead);
      expect(d.keys).toEqual(tools);
      for (let b = Math.max(0, d.cut - d.lead); b < n; b++) {
        const lo = from[b], hi = b + 1 < n ? from[b + 1] : Infinity;
        const all = tools.reduce((a, t) => a + on(t, lo, hi), 0);
        tools.forEach((t, i) => expect(v.share[i][b], `${range} day ${b} ${t}`).toBe(start[i] < hi ? on(t, lo, hi) / all : null));
      }
      const wk = duelView(d, new Set(), "week"), b = from.indexOf(Date.parse("2026-10-14T00:00:00Z"));
      const lo = Date.parse("2026-10-08T00:00:00Z"), hi = Date.parse("2026-10-15T00:00:00Z");
      expect(wk.share[0][b], "the week after opus-5, counted from the records themselves").toBe(on("claude", lo, hi) / tools.reduce((a, t) => a + on(t, lo, hi), 0));
    }
  });

  // Kimi Code all month, switching to k3 21 days ago; Claude Code's files start 14 days ago (its cleanup took the rest) and
  // hold most of the tokens; Codex starts 5 days ago with under 10% of them.
  const gone: UsageRecord[] = [];
  for (let d = 40; d >= 0; d--) gone.push(day(d, d > 21 ? "k2" : "k3", "kimi", 100));
  for (let d = 14; d >= 0; d--) gone.push(day(d, "opus-5", "claude", 900));
  for (let d = 5; d >= 0; d--) gone.push(day(d, "gpt-6", "codex", 10));

  it("compares no line before the history start of a tool with a tenth of the range's tokens", () => {
    const d = run(gone, "30d")!;
    expect(d.keys).toEqual(["claude", "kimi", "codex"]);
    expect(d.since).toEqual({ t: Date.parse("2026-10-06T10:00:00Z"), tool: "claude" });
    expect(d.cut - d.lead).toBe(15);
    const v = duelView(d, new Set(), "day");
    for (const row of v.share) expect(row.slice(0, 15).every((x) => x === null), "Kimi alone is not 100%").toBe(true);
    expect(v.value[1].slice(0, 15), "what Kimi recorded is still there to read").toEqual(Array(15).fill(100));
    expect(v.value[0].slice(0, 15), "Claude Code has no history yet").toEqual(Array(15).fill(null));
    expect([v.share[0][15], v.share[1][15], v.share[2][15]]).toEqual([0.9, 0.1, null]);
    expect(v.share[2][24], "Codex from its own first day").toBe(10 / 1010);
    expect(run(gone.filter((r) => r.tool !== "claude"), "30d")!.since, "Codex starts late but holds under 10%").toBeNull();
    expect(run(gone.filter((r) => r.tool !== "kimi"), "30d")!.since?.tool, "the latest start among the large tools").toBe("claude");
    expect(run(gone, "7d")!.since, "a start before the day grid changes nothing").toBeNull();
    const byModel = run(gone, "30d", "model")!;
    expect(byModel.since?.tool, "whatever the grouping").toBe("claude");
    expect(duelView(byModel).share.every((row) => row.slice(0, 15).every((x) => x === null))).toBe(true);
  });

  const at = (iso: string, model: string, tool: UsageRecord["tool"], input: number): UsageRecord => ({ ...rec(0, model, "/p", input, 0, tool), ts: Date.parse(iso) });

  it("keeps a week with only unpriced cost Unpriced, not $0", () => {
    const d = run([at("2026-09-21T10:00:00Z", "a", "claude", 100), at("2026-09-21T10:00:00Z", "b", "codex", 100), at("2026-10-19T10:00:00Z", "free-model", "claude", 100), at("2026-10-19T10:00:00Z", "b", "codex", 100)], "30d", "tool", "cost")!;
    const v = duelView(d, new Set(), "week"), i = d.keys.indexOf("claude");
    expect([v.share[i][28], v.value[i][28]]).toEqual([null, null]);
    expect(v.share[d.keys.indexOf("codex")][28]).toBe(1);
  });

  it("keeps a priced $0 week at 0% wherever the unpriced response falls", () => {
    const zero: ModelPrice = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 };
    const priced = (m: string) => (m === "zero-model" ? zero : price(m));
    const base = [at("2026-10-01T10:00:00Z", "a", "claude", 100), at("2026-10-01T10:00:00Z", "b", "codex", 100), at("2026-10-18T10:00:00Z", "zero-model", "claude", 100), at("2026-10-20T10:00:00Z", "b", "codex", 100)];
    for (const when of ["2026-10-18T11:00:00Z", "2026-10-19T10:00:00Z"]) {
      const d = duel([...base, at(when, "free-model", "claude", 100)], s, "7d", NOW, "tool", "cost", priced, Infinity)!;
      const v = duelView(d, new Set(), "week"), i = d.keys.indexOf("claude");
      expect([v.share[i][6], v.value[i][6]], when).toEqual([0, 0]);
    }
    const early = duel([at("2026-10-10T10:00:00Z", "zero-model", "claude", 100), at("2026-10-17T10:00:00Z", "free-model", "claude", 100), at("2026-10-10T10:00:00Z", "b", "codex", 100), at("2026-10-14T10:00:00Z", "b", "codex", 100), at("2026-10-15T10:00:00Z", "b", "codex", 100)], s, "7d", NOW, "tool", "cost", priced, Infinity)!;
    const ev = duelView(early, new Set(), "week"), c = early.keys.indexOf("claude");
    expect(early.unpriced, "nothing priced in the range itself").toContain("claude");
    expect([ev.share[c][0], ev.value[c][0]], "a priced $0 before the range still makes the window known").toEqual([0, 0]);
  });

  it("shares a 7-day window by the cost inside it, even for a line unpriced in the range", () => {
    const r = [at("2026-10-10T10:00:00Z", "a", "claude", 100), at("2026-10-10T10:00:00Z", "b", "codex", 100), at("2026-10-14T10:00:00Z", "b", "codex", 100), at("2026-10-15T10:00:00Z", "b2", "codex", 100), at("2026-10-17T10:00:00Z", "free-model", "claude", 100)];
    const d = run(r, "7d", "tool", "cost")!;
    const v = duelView(d, new Set(), "week"), i = d.keys.indexOf("claude"), j = d.keys.indexOf("codex");
    expect(d.unpriced).toContain("claude");
    expect([v.share[i][0], v.share[j][0]]).toEqual([1 / 3, 2 / 3]);
    const cost = (tool: string) => r.filter((x) => x.tool === tool && x.ts < Date.parse("2026-10-17T00:00:00Z")).reduce((a, x) => a + (costOf(x, price(x.model)) ?? 0), 0);
    const all = cost("claude") + cost("codex");
    expect([v.share[i][2], v.share[j][2]], "the 7 days to Oct 16, from the records' cost").toEqual([cost("claude") / all, cost("codex") / all]);
  });

  it("compares every hour of the day the large tool starts on, from the records themselves", () => {
    const r = [at("2026-10-01T10:00:00Z", "b", "codex", 100), at("2026-10-20T09:00:00Z", "b", "codex", 100), at("2026-10-20T10:00:00Z", "a", "claude", 100), at("2026-10-20T11:00:00Z", "b2", "codex", 100)];
    const d = run(r, "today")!;
    expect(d.since?.tool).toBe("claude");
    expect(d.cut, "the start day counts whole, as on the day grid").toBe(0);
    const v = duelView(d), i = d.keys.indexOf("claude"), j = d.keys.indexOf("codex");
    const hour = (tool: string, t: number) => r.filter((x) => x.tool === tool && x.ts >= t && x.ts < t + 3600e3).reduce((a, x) => a + totalOf(x), 0);
    const h9 = d.t.indexOf(Date.parse("2026-10-20T09:00:00Z"));
    expect([v.share[i][h9], v.share[j][h9]], "before Claude Code's first record: no Claude Code share, Codex counted").toEqual([null, 1]);
    for (const b of [h9 + 1, h9 + 2]) {
      const t = d.t[b], all = hour("claude", t) + hour("codex", t);
      expect([v.share[i][b], v.share[j][b]]).toEqual([hour("claude", t) / all, hour("codex", t) / all]);
    }
  });

  it("averages over 7 days as a ratio of sums", () => {
    const two = [day(9, "a", "claude", 50), day(9, "b", "codex", 50), day(1, "a", "claude", 100), day(1, "b", "codex", 100), day(0, "a", "claude", 900), day(0, "b", "codex", 100)];
    const d = run(two, "7d")!;
    const v = duelView(d, new Set(), "week");
    expect(v.averaged).toBe(true);
    expect(v.share[0][6], "1,000 of 1,200, not the mean of 50% and 90%").toBe(1000 / 1200);
    expect(v.value[0][6]).toBe(1000);
    expect(duelView(d, new Set(), "day").share[0], "daily: no share on a day with nothing recorded").toEqual([null, null, null, null, null, 0.5, 0.9]);
    expect(v.share[0], "the first days' weeks reach back into the day grid; nothing in the 7 days to Oct 18 is no share, never 0%").toEqual([0.5, 0.5, 0.5, 0.5, null, 0.5, 1000 / 1200]);
    expect(v.start[0], "from both tools' first day, not before").toBe(Date.parse("2026-10-11T00:00:00Z"));
    expect(v.start[6]).toBe(Date.parse("2026-10-14T00:00:00Z"));
  });

  it("averages the last 7 days from their records, and clamps the average at the history start", () => {
    const d = run(gone, "30d")!;
    const v = duelView(d, new Set(), "week");
    const week = d.keys.map((k) => gone.filter((r) => r.tool === k && r.ts >= Date.parse("2026-10-14T00:00:00Z")).reduce((a, r) => a + totalOf(r), 0));
    expect(week).toEqual([6300, 700, 60]);
    expect(v.share.map((row) => row[29])).toEqual(week.map((x) => x / 7060));
    expect(v.share.every((row) => row.slice(0, 15).every((x) => x === null))).toBe(true);
    expect([v.share[0][15], v.share[1][15]], "the start day alone, not Kimi's week before it").toEqual([0.9, 0.1]);
    expect(v.share[0][17]).toBe(2700 / 3000);
    expect(v.start[17]).toBe(Date.parse("2026-10-06T00:00:00Z"));
    expect(v.value[1][17]).toBe(300);
    const hourly = run([...gone, day(0, "opus-5", "claude", 5)], "24h")!;
    expect(duelView(hourly, new Set(), "week"), "a single day is not averaged").toMatchObject({ averaged: false, share: duelView(hourly).share });
  });

  it("averages N lines and Other so each day still adds up to 100%", () => {
    const r: UsageRecord[] = [];
    for (let d = 20; d >= 0; d--) r.push(day(d, "m1", "claude", 100 + d), day(d, "m2", "codex", 50), day(d, "m3", "muse", d % 3 ? 20 : 0), day(d, "m4", "kimi", 10), day(d, "m5", "grok", 5));
    const d = run(r, "30d", "model", "total", 3)!;
    expect(d.keys).toEqual(["m1", "m2", "m3", OTHER]);
    const v = duelView(d, new Set(), "week");
    for (let b = 9; b < 30; b++) expect(v.share.reduce<number>((a, row) => a + (row[b] ?? 0), 0), `day ${b}`).toBeCloseTo(1, 9);
    expect(v.share[3][29], "Other sums its members over the week").toBe(105 / v.value.reduce<number>((a, row) => a + (row[29] ?? 0), 0));
    expect(v.share.every((row) => row.slice(0, 9).every((x) => x === null)), "before any history").toBe(true);
  });
});

describe("project colours", () => {
  const at = (h: number, project: string) => rec(h, "a", project, 1, 1);
  const colours = (records: UsageRecord[]) => projectColors()(records);
  it("gives the projects of a history a colour each, whatever their names", () => {
    for (let k = 0; k < 50; k++) {
      const map = colours(Array.from({ length: 36 }, (_, i) => at(500 - i, `/home/u/${k}-${i}`)));
      expect(new Set(map.values()).size).toBe(36);
    }
  });
  it("a new project never takes the colour of one still in use, however many came before", () => {
    // 300 projects in turn, each used for a while, with 20 of them going on at any time.
    const records = Array.from({ length: 6000 }, (_, i) => at(6000 - i, `/p/${Math.floor(i / 20) + (i % 20)}`)), map = colours(records);
    for (let i = 0; i + 200 <= records.length; i += 200) {
      const now = new Set(records.slice(i, i + 200).map((r) => r.project!));
      expect(new Set([...now].map((p) => map.get(p))).size).toBe(now.size);
    }
  });
  it("keeps every colour when a project appears, and reads only the new records", () => {
    const keyed: Keyed = new Map(), own = projectColors();
    let records = fromWire({ change: { added: Array.from({ length: 60 }, (_, i): [string, UsageRecord] => [`k${i}`, at(100 - i, `/p/${i}`)]), changed: [], removed: [] } }, keyed, []).records!;
    const before = new Map(own(records));
    records = fromWire({ change: { added: [["new", at(1, "/p/new")]], changed: [], removed: [] } }, keyed, records).records!;
    const after = own(records);
    for (const [p, c] of before) expect(after.get(p)).toBe(c);
    expect([...after]).toEqual([...colours(records)]);
    expect(own(records), "the same object until a project appears").toBe(after);
  });
});

describe("live updates", () => {
  const live = (n: number, tool: UsageRecord["tool"] = "claude", model = "a"): [string, UsageRecord] => [`${tool}:${n}`, { ...rec(0, model, `/p${n % 3}`, 10, 1, tool), ts: NOW + n * 1000 }];
  /** The page's record list after the whole history and then each change, as main sends them. */
  function* feed(...changes: { added?: [string, UsageRecord][]; changed?: [string, UsageRecord][] }[]) {
    const keyed: Keyed = new Map(), first = [...recs].sort((a, b) => a.ts - b.ts);
    let records = fromWire({ recordsJson: JSON.stringify(first), keysJson: JSON.stringify(first.map((_, i) => `r${i}`)) }, keyed).records!;
    yield records;
    for (const c of changes) yield (records = fromWire({ change: { added: [], changed: [], removed: [], ...c } }, keyed, records).records!);
  }
  const changes = [{ added: [live(1)] }, { added: [live(3, "muse", "new-model"), live(2)] }, { changed: [live(1, "codex", "b")] }, { added: [live(4)] }];

  it("a selection extended by new records is the selection a full read gives, for every range and scope", () => {
    for (const range of ["24h", "7d", "month"] as const) for (const scope of [emptyScope(), { ...emptyScope(), tools: ["claude" as const] }]) {
      const choose = selector();
      let now = NOW;
      for (const records of feed(...changes)) {
        now += 5000;
        const got = choose(records, scope, range, now), full = select(records, scope, range, now);
        expect(got.cur, range).toEqual(full.cur);
        expect(got.prev, range).toEqual(full.prev);
        expect(selectShared(records, scope, range, now).cur, "two widgets on one selection share its list").toBe(selectShared(records, scope, range, now + 1).cur);
      }
    }
  });

  it("the names seen are the same object until a new one appears, and match a full read", () => {
    const see = seenIn(), all = [...feed(...changes)].map((records) => [see(records), seenIn()(records)] as const);
    for (const [got, full] of all) expect([[...got.models], got.projects]).toEqual([[...full.models], full.projects]);
    expect(all[1][0], "/p1 is known, so the colours stay").toBe(all[0][0]);
    expect(all[2][0]).not.toBe(all[1][0]);
    expect([...all[2][0].models.keys()].at(-1)).toBe("new-model");
  });
});
