// Records sent as a JSON string arrive identical to what the previous structured-clone transfer delivered.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { HistoryDb } from "../src/main/history/db";
import { scan, type Source } from "../src/main/history/scan";
import { emptyScope } from "../src/shared/dashboards";
import { select, series, totals } from "../src/shared/dashdata";
import { priceLookup } from "../src/shared/pricing";
import { fromWire, toWire, type Keyed, type Patch } from "../src/shared/wire";
import type { RecordChange, UsageRecord } from "../src/shared/types";
import { mergedRecords } from "./merged";

// IPC and the context bridge copy with the structured clone algorithm; this is what the page received before.
const viaOldTransfer = (records: UsageRecord[]) => structuredClone(records);
const keyedOf = (records: UsageRecord[]) => new Map(records.map((r, i) => [`k${i}`, r]));
const viaWire = (records: UsageRecord[]) => fromWire(structuredClone(toWire({ keyed: keyedOf(records) })), new Map()).records!;

describe("records over the wire", () => {
  it("history read from tool-shaped files arrives identical, in the same order", async () => {
    const root = mkdtempSync(join(tmpdir(), "toolstat-wire-"));
    try {
      mkdirSync(join(root, "claude/-home-u-a"), { recursive: true }); mkdirSync(join(root, "codex/2026/10/18"), { recursive: true });
      const claude = (id: string, ts: string, cwd: string | null) => JSON.stringify({ type: "assistant", uuid: `u${id}`, timestamp: ts, requestId: `r${id}`, ...(cwd ? { cwd } : {}),
        message: { model: "claude-opus-5-5", id, usage: { input_tokens: 3, output_tokens: 40, cache_read_input_tokens: 900, cache_creation_input_tokens: 70, cache_creation: { ephemeral_1h_input_tokens: 30 } } } });
      writeFileSync(join(root, "claude/-home-u-a/s.jsonl"), [claude("m1", "2026-10-18T09:00:00Z", "/home/u/a"), claude("m2", "2026-10-18T09:05:00Z", null)].join("\n") + "\n");
      const cx = (type: string, payload: object, ts: string) => JSON.stringify({ timestamp: ts, type, payload });
      writeFileSync(join(root, "codex/2026/10/18/rollout-x.jsonl"), [
        cx("session_meta", { id: "s", cwd: "/home/u/b" }, "2026-10-18T08:00:00Z"),
        cx("turn_context", { turn_id: "t1", model: "gpt-6.1-sol", cwd: "/home/u/b" }, "2026-10-18T08:59:00Z"),
        cx("token_usage_record", { turn_id: "t1", response_id: "x1", usage: { input_tokens: 500, cached_input_tokens: 200, output_tokens: 9 } }, "2026-10-18T09:01:00Z"),
        cx("token_usage_record", { turn_id: "t1", response_id: "x2", usage: { input_tokens: 70, output_tokens: 4 } }, "2026-10-18T09:02:00Z"), // no cached figure: input unsplit
      ].join("\n") + "\n");
      const sources: Source[] = [{ tool: "claude", dir: join(root, "claude"), match: (n) => n.endsWith(".jsonl") }, { tool: "codex", dir: join(root, "codex"), match: (n) => n.startsWith("rollout-") }];
      const recs = mergedRecords((await scan(sources, new HistoryDb())).cache);
      expect(recs.length).toBe(4);
      expect(recs.some((r) => r.inputUnsplit) && recs.some((r) => r.project === null)).toBe(true);
      expect(viaWire(recs)).toEqual(viaOldTransfer(recs));
      expect(viaWire(recs).map((r) => r.ts)).toEqual(recs.map((r) => r.ts));
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("awkward values survive, and every dashboard figure is the same", () => {
    let seed = 3; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const recs: UsageRecord[] = Array.from({ length: 800 }, (_, i) => ({
      ts: 1_790_000_000_000 + i * 61_000, tool: rnd() < 0.5 ? "claude" : "codex", model: ["claude-opus-5-5", "gpt-6.1-sol", "unknown", "név/ünïcode \"q\""][i % 4],
      project: rnd() < 0.1 ? null : `/home/u/p${i % 9}|with|pipes`, input: Math.floor(rnd() * 1e9), cacheRead: rnd() < 0.1 ? null : rnd() * 1e6, cacheWrite: rnd() < 0.1 ? null : 0,
      cacheWrite1h: 0, output: Math.floor(rnd() * 1e4), ...(i % 7 === 0 ? { inputUnsplit: true } : {}),
    }));
    const a = viaOldTransfer(recs), b = viaWire(recs);
    expect(b).toEqual(a);
    const price = priceLookup({ fetchedAt: "x", source: "bundled" as const, lastError: null, models: { "claude-opus-5-5": { input: 4e-6, output: 2e-5, cacheRead: 2e-7, cacheWrite: 5e-6, cacheWrite1h: 8e-6 } } });
    const figures = (records: UsageRecord[]) => {
      const { P, cur, prev } = select(records, emptyScope(), "90d", recs.at(-1)!.ts);
      return [totals(cur, price), totals(prev, price), ...(["tool", "project", "model"] as const).flatMap((g) => (["total", "cost", "output"] as const).map((m) => series(cur, P, g, m, price, 6)))];
    };
    expect(JSON.stringify(figures(b))).toBe(JSON.stringify(figures(a)));
  });

  it("a progress update without records stays without them, so current records are kept", () => {
    const status = { history: { scanning: true, filesTotal: 9, filesDone: 3 } } as never;
    expect(toWire(status)).toEqual(status);
    expect("records" in fromWire(toWire(status), new Map())).toBe(false);
    // Partial pushes during a first read: each decodes to the prefix that was sent, in order.
    const recs = Array.from({ length: 50 }, (_, i) => ({ ts: i, tool: "claude", model: "m", project: null, input: i, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: 1 }) as UsageRecord);
    for (const n of [0, 1, 20, 50]) expect(fromWire(toWire({ keyed: keyedOf(recs.slice(0, n)) }), new Map()).records).toEqual(recs.slice(0, n));
  });
});

describe("a live read's change over the wire", () => {
  const rec = (ts: number, output: number): UsageRecord => ({ ts, tool: "claude", model: "m", project: "/p", input: 1, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output });

  it("adds, changes and removes records by key and leaves the page as sending the whole history again would", () => {
    const main: Keyed = new Map([["a", rec(1, 1)], ["b", rec(2, 2)], ["c", rec(3, 3)]]), page: Keyed = new Map();
    const send = (p: Patch) => fromWire(structuredClone(toWire(p)), page);
    send({ keyed: main });
    const change: RecordChange = { added: [["d", rec(0, 4)], ["e", rec(5, 5)]], changed: [["b", rec(4, 20)]], removed: ["a"] };
    main.delete("a");
    for (const [k, r] of [...change.added, ...change.changed]) main.set(k, r);
    const got = send({ change });
    expect(got.records!.map((r) => r.output), "in time order, with the changed record moved").toEqual([4, 3, 20, 5]);
    expect(got.records).toEqual(fromWire(toWire({ keyed: main }), new Map()).records);
    expect(page).toEqual(main);
    expect("records" in send({ history: { scanning: false } as never })).toBe(false);
    expect(page).toEqual(main);
  });
});

describe("a live change given the page's last records", () => {
  let seed = 11; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  const rec = (ts: number): UsageRecord => ({ ts, tool: "claude", model: "m", project: null, input: Math.floor(rnd() * 1e6), cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: 1 });
  const start = () => {
    const main: Keyed = new Map(Array.from({ length: 300 }, (_, i) => [`k${i}`, rec(1000 + Math.floor(i / 3) * 10)]));
    const page: Keyed = new Map();
    const ref: Keyed = new Map();
    let last = fromWire(structuredClone(toWire({ keyed: main })), page).records!;
    for (const [k, r] of page) ref.set(k, r);
    const send = (change: RecordChange) => {
      for (const k of change.removed) ref.delete(k);
      for (const [k, r] of [...change.added, ...change.changed]) ref.set(k, r);
      last = fromWire(toWire({ change }), page, last).records!;
      return { got: last, want: [...ref.values()].sort((a, b) => a.ts - b.ts) };
    };
    return { send, page, last: () => last };
  };

  it("arrives as the same records in the same order, ties included, whatever the change", () => {
    const s = start();
    let n = 0, top = 4000;
    const key = () => `n${n++}`;
    const live: string[] = Array.from({ length: 300 }, (_, i) => `k${i}`);
    const pickLive = () => live[Math.floor(rnd() * live.length)];
    for (let step = 0; step < 400; step++) {
      const kind = step % 8, change: RecordChange = { added: [], changed: [], removed: [] };
      if (kind <= 2) for (let j = 0; j < 1 + (step % 4); j++) change.added.push([key(), rec(top += j % 2 ? 0 : 7)]);
      if (kind === 3) change.added.push([key(), rec(top)], [key(), rec(top)]);
      if (kind === 4) change.added.push([key(), rec(1000 + Math.floor(rnd() * 3000))]);
      if (kind === 5) change.changed.push([pickLive(), rec(1000 + Math.floor(rnd() * 3000))]);
      if (kind === 6) { const k = pickLive(); change.removed.push(k); live.splice(live.indexOf(k), 1); }
      if (kind === 7) change.added.push([pickLive(), rec(top + 1)]);
      for (const [k] of change.added) if (!live.includes(k)) live.push(k);
      const { got, want } = s.send(change);
      expect(got.length).toBe(want.length);
      expect(got.every((r, i) => r === want[i]), `step ${step}, change kind ${kind}`).toBe(true);
    }
  });

  it("sorts only the new records when a change adds records at or after the newest", () => {
    const s = start();
    const wire = structuredClone(toWire({ change: { added: [["x", rec(9000)], ["y", rec(9000)], ["z", rec(8000)]], changed: [], removed: [] } }));
    const sort = vi.spyOn(Array.prototype, "sort");
    let got: UsageRecord[], sorted: number[];
    try { got = fromWire(wire, s.page, s.last()).records!; sorted = sort.mock.contexts.map((c) => (c as unknown[]).length); } finally { sort.mockRestore(); }
    expect(sorted.filter((len) => len > 3)).toEqual([]);
    const want = [...s.page.values()].sort((a, b) => a.ts - b.ts);
    expect(got.length === want.length && got.every((r, i) => r === want[i])).toBe(true);
  });
});
