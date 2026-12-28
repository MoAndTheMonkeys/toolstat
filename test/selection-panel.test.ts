import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { defaultDashboard, emptyScope, type Scope } from "../src/shared/dashboards";
import type { UsageRecord } from "../src/shared/types";

(globalThis as any).window = { toolstat: {} };
const { SelectionPanel } = await import("../src/renderer/src/dash/Dashboard");
const NOW = new Date(2026, 9, 20, 12).getTime();
const rec = (model: string, project: string, input: number): UsageRecord => ({ ts: NOW - 60e3, tool: "claude", model, project, input, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: 0 });
const panel = (records: UsageRecord[], scope: Partial<Scope> = {}) => {
  const noop = () => {};
  const html = renderToStaticMarkup(createElement(SelectionPanel, { d: { ...defaultDashboard(), scope: { ...emptyScope(), ...scope } }, records, now: NOW, toggle: noop, clear: noop, clearAll: noop, onClose: noop, name: (_g, k) => k, color: () => "#888888" }));
  return { html, listed: new Set([...html.matchAll(/<span class="fname">([^<]*)</g)].map((m) => m[1])) };
};

describe("the selection panel", () => {
  const many = Array.from({ length: 300 }, (_, i) => rec(`m${i % 80}`, `/p/${i}`, 1000 - i));
  it("says how many projects it does not list, and how to reach them", () => {
    const { html, listed } = panel(many);
    expect([...listed].filter((x) => x.startsWith("/p/"))).toHaveLength(60);
    expect(html).toContain("240 more: type a name above to find one.");
    expect(panel(many.slice(0, 60)).html).not.toContain("more: type");
  });
  it("lists every ticked project, however little it was used", () => {
    expect(panel(many, { projects: ["/p/299"] }).listed).toContain("/p/299");
  });
  it("lists every model: they have no search", () => {
    expect([...panel(many).listed].filter((x) => /^m\d+$/.test(x))).toHaveLength(80);
  });
  it("keeps a ticked tool on the list after a week without use, so it can be unticked", () => {
    expect(panel(many, { tools: ["muse"] }).listed).toContain("muse");
  });
});
