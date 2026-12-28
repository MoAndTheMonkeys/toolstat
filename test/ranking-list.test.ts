// The ranking's full list, opened by its last line, while a tool is working.
import { act, createElement } from "react";
import { expect, it } from "vitest";
import { emptyScope, newElement, defaultDashboard, type DashElement } from "../src/shared/dashboards";
import type { UsageRecord } from "../src/shared/types";
import { mount } from "./dom";
const { Widget } = await import("../src/renderer/src/dash/Dashboard");

const NOW = new Date(2026, 9, 20, 12).getTime();
const rec = (project: string, input: number): UsageRecord => ({ ts: NOW - 60e3, tool: "claude", model: "opus", project, input, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: 0 });
const RECORDS = Array.from({ length: 30 }, (_, i) => rec(`/p/${i}`, 3000 - i * 10));
interface El { attributes: Record<string, string>; childNodes: El[]; textContent: string }
const all = (e: El): El[] => [e, ...e.childNodes.flatMap(all)];

it("stays open when new use changes the order, and closes for another range", async () => {
  const doc = document as unknown as { createElement: (t: string) => object }, plain = doc.createElement.bind(doc);
  doc.createElement = (t) => Object.assign(plain(t), { clientWidth: 700, clientHeight: 250 });
  const root = mount(), noop = () => {}, e: DashElement = newElement("bars", "7d", { group: "project", measure: "total" });
  const snap = { history: { complete: true, earliest: {} }, settings: { folders: [{ enabled: true }], colors: {} }, hub: { accounts: [] }, toolAccounts: [], limits: {}, tools: {}, prices: { fetchedAt: "2026-10-01" } };
  const d = { ...defaultDashboard(), scope: emptyScope() }, name = (_g: string, k: string) => k, color = () => "#888888", price = () => null;
  const draw = (records: UsageRecord[], el = e) => root.render(createElement(Widget, { e: el, p: { d, snap, records, now: NOW, price, name, color, focus: false } as never, pick: noop, first: true, last: true, onChange: noop, onMove: noop, onRemove: noop }));
  const open = () => root.el.textContent.includes("Show the top 10 only");
  await draw(RECORDS);
  const more = all(root.el as unknown as El).find((x) => x.attributes["aria-label"]?.startsWith("Other · "))!;
  const props = Object.entries(more).find(([k]) => k.startsWith("__reactProps"))![1] as unknown as { onClick: () => void };
  await act(async () => props.onClick());
  expect(open()).toBe(true);
  await draw([...RECORDS, rec("/p/1", 500)]); // the second project passes the first
  expect(open(), "after new use").toBe(true);
  await draw(RECORDS, { ...e, range: "30d" });
  expect(open(), "for another range").toBe(false);
  await root.unmount();
  doc.createElement = plain;
});
