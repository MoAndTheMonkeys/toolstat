import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { emptyScope, newElement, type DashElement, type ElementKind } from "../src/shared/dashboards";
import type { ModelPrice, UsageRecord } from "../src/shared/types";
import { mount } from "./dom";
const { Widget } = await import("../src/renderer/src/dash/Dashboard");

const NOW = new Date(2026, 11, 7, 14, 20).getTime();
const rec = (i: number): UsageRecord => ({ ts: NOW - i * 37 * 60e3, tool: "claude", model: ["m-a", "m-b", "m-c"][i % 3], project: `/p/${i % 5}`, input: 100 + i, cacheRead: 50, cacheWrite: 10, cacheWrite1h: 0, output: 20 });
const RECORDS = Array.from({ length: 3000 }, (_, i) => rec(i));
const PRICE: ModelPrice = { input: 1e-6, output: 2e-6, cacheRead: 1e-7, cacheWrite: 1e-6, cacheWrite1h: 2e-6 };

function board(kind: ElementKind) {
  let calls = 0;
  const priced = () => (_model: string) => { calls++; return PRICE; };
  const e: DashElement = newElement(kind, "90d", { measure: "cost" });
  const d = { id: "d", name: "D", range: "90d", scope: emptyScope(), elements: [e], updatedAt: 0 };
  const snap = (filesDone: number) => ({ settings: { folders: [{ enabled: true }], limitIntervalMin: 5, hiddenLimits: [] }, prices: { fetchedAt: "2026-12-01" }, history: { earliest: {}, complete: true, scanning: true, filesDone }, hub: { accounts: [] }, limits: {} });
  const props = (over: Record<string, unknown>) => ({
    d, snap: snap(1), records: RECORDS, now: NOW, price: base,
    name: (_g: string, k: string) => k, color: () => "#888", focus: false, ...over,
  });
  const base = priced();
  const noop = () => {};
  const root = mount();
  const draw = (over: Record<string, unknown> = {}) => root.render(createElement(Widget, { e, p: props(over) as never, pick: noop, first: true, last: true, onChange: noop, onMove: noop, onRemove: noop }));
  const work = async (over: Record<string, unknown>) => { calls = 0; await draw(over); return calls; };
  return { draw, work, priced, base, snap, text: () => root.el.textContent };
}

describe.each(["activity", "share", "kpis", "bars", "heatmap", "table"] as ElementKind[])("a 90-day cost %s widget", (kind) => {
  it("prices no record again for a render that brings only a status patch and new name and colour functions", async () => {
    const b = board(kind);
    await b.draw();
    expect(await b.work({ snap: b.snap(2), name: (_g: string, k: string) => k, color: () => "#888" })).toBe(0);
  });

  it("prices the records again when new history or new prices arrive", async () => {
    const b = board(kind);
    await b.draw();
    expect(await b.work({ records: [rec(-1), ...RECORDS] })).toBeGreaterThan(RECORDS.length / 2);
    expect(await b.work({ records: [rec(-1), ...RECORDS], price: b.priced() })).toBeGreaterThan(RECORDS.length / 2);
  });
});

describe.each(["activity", "share", "kpis", "bars", "heatmap", "table"] as ElementKind[])("a 90-day cost %s widget on the 30-second clock", (kind) => {
  it("prices no record again while the clock moves inside one bucket and no record arrives", async () => {
    const b = board(kind);
    await b.draw();
    expect(await b.work({ now: NOW + 30e3 })).toBe(0);
    expect(await b.work({ now: NOW + 60e3 })).toBe(0);
  });
});

it("the heartbeat still follows the clock: a model goes from live to idle with no new record", async () => {
  const b = board("heartbeat");
  await b.draw({ records: [rec(0)] });
  expect(b.text()).toContain("Live");
  await b.draw({ records: [rec(0)], now: NOW + 6 * 60e3 });
  expect(b.text()).not.toContain("Live");
  expect(b.text()).toContain("Last 6 min");
});
