// The change from the period before, and the live charts, say only what holds for the selection they show.
import { createElement } from "react";
import { beforeAll, describe, expect, it } from "vitest";
import { defaultDashboard, emptyScope, newElement, type DashElement, type ElementKind, type Scope } from "../src/shared/dashboards";
import type { ModelPrice, ToolId, UsageRecord } from "../src/shared/types";
import { mount } from "./dom";
const { Widget } = await import("../src/renderer/src/dash/Dashboard");

beforeAll(() => { process.env.TZ = "UTC"; });
const NOW = Date.parse("2026-10-20T12:00:00Z"), DAY = 864e5;
const PRICE: ModelPrice = { input: 1e-6, output: 2e-6, cacheRead: 1e-7, cacheWrite: 1e-6, cacheWrite1h: 2e-6 };
const rec = (daysAgo: number, model: string, tool: ToolId = "claude", input = 1e6): UsageRecord => ({ ts: NOW - daysAgo * DAY, tool, model, project: "/p", input, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: 0 });
const inOrder = (r: UsageRecord[]) => r.sort((a, b) => a.ts - b.ts);

async function text(kind: ElementKind, records: UsageRecord[], o: { scope?: Partial<Scope>; earliest?: object; extra?: Partial<DashElement> } = {}) {
  const scope = { ...emptyScope(), ...o.scope }, e = newElement(kind, "7d", o.extra);
  const snap = { history: { complete: true, earliest: o.earliest ?? {} }, settings: { folders: [{ enabled: true }], colors: {} }, hub: { accounts: [] }, toolAccounts: [], limits: {}, tools: {}, prices: { fetchedAt: "2026-10-01" } };
  const p = { d: { ...defaultDashboard(), scope }, snap, records: inOrder(records), now: NOW, price: (m: string) => (m === "new-model" ? null : PRICE), name: (_g: string, k: string) => k, color: () => "#888888", focus: false };
  const root = mount(), noop = () => {};
  await root.render(createElement(Widget, { e, p: p as never, pick: noop, first: true, last: true, onChange: noop, onMove: noop, onRemove: noop }));
  const out = root.el.textContent;
  await root.unmount();
  return out;
}

describe("cost change from the period before", () => {
  const many = (n: number, daysAgo: number, model: string) => Array.from({ length: n }, (_, i) => rec(daysAgo + i / 1000, model));
  it("is not given when far more of one period has a price than of the other", async () => {
    // Last week ran on a model with no price yet; this week on one that has a price. Only the prices changed.
    const records = [...many(1, 9, "opus"), ...many(99, 9.2, "new-model"), ...many(100, 2, "opus")];
    for (const out of [await text("kpis", records), await text("number", records, { extra: { measure: "cost" } })]) expect(out).not.toMatch(/9900%/);
    expect(await text("kpis", records), "tokens and responses still compare").toContain("0.0% vs previous");
  });
  it("is given when about the same part of both has one", async () => {
    expect(await text("number", [...many(50, 9, "opus"), ...many(50, 9.2, "new-model"), ...many(100, 2, "opus"), ...many(95, 3, "new-model")], { extra: { measure: "cost" } })).toContain("↑ 100% vs previous");
  });
});

describe("a selection", () => {
  const records = [rec(1, "opus"), rec(9, "opus"), rec(1, "sol", "codex")], earliest = { claude: NOW - 90 * DAY, codex: NOW - 1 * DAY };
  it("is compared when the tools it holds have their history, whatever another tool has", async () => {
    expect(await text("kpis", records, { earliest })).toContain("No comparison · Codex history starts Oct 19");
    expect(await text("kpis", records, { earliest, scope: { models: ["opus"] } })).not.toContain("Codex");
    expect(await text("kpis", records, { earliest, scope: { models: ["sol"] } })).toContain("No comparison · Codex history starts Oct 19");
  });
  it("narrows the heartbeat as it narrows every other chart, pinned or not", async () => {
    const live = [rec(0.001, "opus"), rec(0.002, "sol", "codex")];
    expect(await text("heartbeat", live)).toMatch(/sol.*opus|opus.*sol/s);
    for (const o of [{ scope: { tools: ["codex" as const] } }, { extra: { pinned: { ...emptyScope(), tools: ["codex" as const] } } }]) {
      const out = await text("heartbeat", live, o);
      expect(out).toContain("sol");
      expect(out).not.toContain("opus");
    }
    expect(await text("heartbeat", [rec(0.001, "opus")], { scope: { tools: ["codex"] } })).toContain("No recorded usage in the last hour for this selection.");
  });
  it("cannot be pinned to Limits, which shows a tool of its own choice", async () => {
    expect(await text("limits", [])).not.toContain("Pin to the current selection");
    expect(await text("activity", [])).toContain("Pin to the current selection");
  });
});
