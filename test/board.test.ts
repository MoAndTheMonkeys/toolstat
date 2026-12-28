// A whole dashboard, drawn as the page draws it.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, expect, it, vi } from "vitest";
import { defaultDashboard, newElement, placeInOrder } from "../src/shared/dashboards";
import { projectColor } from "../src/shared/colors";
import type { ModelPrice, UsageRecord } from "../src/shared/types";
import { box } from "./sized";

vi.mock("react", async (real) => (await import("./sized")).sized(await real()));
(globalThis as any).window = { toolstat: {} };
const { DashboardView } = await import("../src/renderer/src/dash/Dashboard");

beforeAll(() => { process.env.TZ = "UTC"; box.w = 1400; box.h = 900; });
const NOW = Date.parse("2026-10-20T12:00:00Z");
const PRICE: ModelPrice = { input: 1e-6, output: 2e-6, cacheRead: 1e-7, cacheWrite: 1e-6, cacheWrite1h: 2e-6 };
const rec = (h: number, project: string): UsageRecord => ({ ts: NOW - h * 3600e3, tool: "claude", model: "a", project, input: 1000 + h, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: 100 });

function board(records: UsageRecord[], colors: Record<string, string> = {}) {
  const elements = placeInOrder([newElement("activity", "7d", { group: "project" }), newElement("bars", "7d", { group: "project", measure: "total" })]);
  const snap = { history: { complete: true, earliest: {} }, settings: { folders: [{ enabled: true }], colors }, hub: { accounts: [] }, toolAccounts: [], limits: {}, tools: {}, prices: { fetchedAt: "2026-10-01" } };
  const noop = () => {};
  const html = renderToStaticMarkup(createElement(DashboardView, { d: { ...defaultDashboard(), elements }, set: noop, snap: snap as any, records, now: NOW, price: () => PRICE, name: (_g, k) => k, color: (_g, k) => colors[`project:${k}`] ?? projectColor(k), focus: false, onRename: noop, onDuplicate: noop, onDelete: null }));
  /** The colour of each project's swatch in the legend, and of its bar in the ranking. */
  return { legend: new Map([...html.matchAll(/class="lsw" style="background:([^"]+)"[^>]*aria-label="Hide ([^"]+)"/g)].map((m) => [m[2], m[1]])), bars: [...html.matchAll(/rx="4" fill="(#[^"]+)"/g)].map((m) => m[1]) };
}

it("six projects have six colours, the same in every chart of the board", () => {
  const twins = ["/p/a"]; // projects whose paths pick one colour
  for (let i = 0; twins.length < 6; i++) if (projectColor(`/p/${i}`) === projectColor("/p/a")) twins.push(`/p/${i}`);
  const { legend, bars } = board(twins.map((p, i) => rec(i + 1, p)));
  expect([...legend.keys()].sort()).toEqual([...twins].sort());
  expect(new Set(legend.values()).size).toBe(6);
  expect(bars).toEqual([...legend.values()]);
});

it("a project's own colour from Settings wins", () => {
  expect(board([rec(1, "/p/a"), rec(2, "/p/b")], { "project:/p/a": "#010203" }).legend.get("/p/a")).toBe("#010203");
});
