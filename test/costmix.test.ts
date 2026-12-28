import { describe, expect, it } from "vitest";
import { costMix } from "../src/shared/dashdata";
import { costOf, costParts } from "../src/shared/pricing";
import type { ModelPrice, UsageRecord } from "../src/shared/types";

const P: ModelPrice = { input: 5e-6, output: 25e-6, cacheRead: 0.5e-6, cacheWrite: 6.25e-6, cacheWrite1h: 10e-6 };
const TIERED: ModelPrice = { ...P, above: { at: 1000, input: 10e-6, output: 50e-6, cacheRead: 1e-6, cacheWrite: 12.5e-6, cacheWrite1h: 20e-6 } };
const rec = (r: Partial<UsageRecord>): UsageRecord => ({ ts: 0, tool: "claude", model: "m", project: "/p", input: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: 0, ...r });

describe("cost by token type", () => {
  it("splits a record's estimate by type, at its long-prompt tier, summing to its whole estimate", () => {
    const r = rec({ input: 100, cacheRead: 2000, cacheWrite: 300, cacheWrite1h: 100, output: 50 });
    const parts = costParts(r, TIERED)!;
    expect(parts.cacheRead).toBeCloseTo(2000 * 1e-6);
    expect(parts.cacheWrite).toBeCloseTo(200 * 12.5e-6 + 100 * 20e-6);
    expect(parts.input + parts.cacheRead + parts.cacheWrite + parts.output).toBeCloseTo(costOf(r, TIERED)!);
    expect(costParts(rec({ input: 10, inputUnsplit: true }), P)).toBeNull();
    expect(costParts(rec({ cacheRead: 10 }), { ...P, cacheRead: null })).toBeNull();
  });

  it("sums cost and tokens of priced responses only, largest cost first, for a blended price per token", () => {
    const m = costMix([
      rec({ input: 1_000, cacheRead: 1_000_000, cacheWrite: 50_000, output: 10_000 }),
      rec({ input: 1_000, output: 10, model: "unknown" }),
    ], (model) => (model === "m" ? P : null));
    expect(m.unpriced).toBe(1);
    expect(m.tokens).toBe(1_061_000);
    expect(m.parts.map((p) => p.type)).toEqual(["cacheRead", "cacheWrite", "output", "input"]);
    expect(m.cost).toBeCloseTo(1_000 * 5e-6 + 1_000_000 * 0.5e-6 + 50_000 * 6.25e-6 + 10_000 * 25e-6);
    expect((m.cost / m.tokens) * 1e6).toBeCloseTo(1.0061, 3);
  });
});
