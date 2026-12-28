import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import { defaultDashboard, newElement } from "../src/shared/dashboards";
import type { DataFolder, ModelPrice, UsageRecord } from "../src/shared/types";

(globalThis as any).window = { toolstat: {} };
const { Widget } = await import("../src/renderer/src/dash/Dashboard");

beforeAll(() => { process.env.TZ = "UTC"; });
const NOW = Date.parse("2026-10-20T12:00:00Z");
const P1: ModelPrice = { input: 1e-6, output: 2e-6, cacheRead: 1e-7, cacheWrite: 1e-6, cacheWrite1h: 2e-6 };
const rec = (daysAgo: number, model = "a"): UsageRecord => ({ ts: NOW - daysAgo * 864e5, tool: "claude", model, project: "/p", input: 1000, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: 100 });
const CLAUDE: DataFolder = { path: "/h/.claude/projects", kind: "claude", enabled: true };
const MESSAGE = "No usage yet. Use a coding tool and it shows here by itself. Is its history elsewhere? Add that folder in Settings, Data.";
const UNTICKED = "Every history folder is unticked. Tick one in Settings, Data.";

function html(kind: Parameters<typeof newElement>[0], folders: DataFolder[] | null, records: UsageRecord[], extra: Parameters<typeof newElement>[2] = {}, view: { focus?: boolean; fetchedAt?: string } = {}) {
  const e = newElement(kind, "7d", extra);
  const snap = { history: { complete: true, earliest: { claude: null, codex: null, muse: null } }, settings: { folders }, hub: { accounts: [] }, toolAccounts: [], limits: {}, tools: {}, prices: { fetchedAt: view.fetchedAt ?? "2026-10-27", source: "bundled", lastError: null, models: {} } };
  const p = { d: defaultDashboard(), snap, records, now: NOW, price: (m: string) => (m === "muse-x" ? null : P1), name: (_g: string, k: string) => k, color: () => "#888", focus: view.focus ?? false };
  const noop = () => {};
  return renderToStaticMarkup(createElement(Widget, { e, p: p as any, pick: noop, first: true, last: true, onChange: noop, onMove: noop, onRemove: noop }));
}

const TOTALS = [["kpis", {}], ["number", { measure: "cost" }], ["number", {}], ["burn", {}]] as const;

describe("cost by token type", () => {
  it("shows the blended price per million and each type's cost and share", () => {
    const out = html("costmix", [CLAUDE], [rec(1)]);
    expect(out).toContain("27 Oct 2026 prices.");
    expect(out).toContain("$1.09 per million");
    expect(out).toContain("1.1K priced");
  });
});

it("one response without a price is one response", () => {
  expect(html("number", [CLAUDE], [rec(1), rec(1, "muse-x")], { measure: "cost" })).toContain("1 unpriced response not included");
});

describe("price date", () => {
  it("names the price list's date on every widget that shows cost, and on no other", () => {
    for (const [kind, extra] of [["kpis", {}], ["burn", {}], ["table", {}], ["number", { measure: "cost" }], ["bars", { measure: "cost" }], ["costmix", {}]] as const) expect(html(kind, [], [], extra), kind).toContain("27 Oct 2026 prices.");
    expect(html("kpis", [], [], {}, { focus: true }), "focus").toContain("27 Oct 2026 prices.");
    expect(html("kpis", [], [], {}, { focus: true }), "focus").not.toContain("Total tokens");
    for (const fetchedAt of ["unknown", "", "2026-13-99"]) expect(html("kpis", [], [], {}, { fetchedAt }), fetchedAt).toContain("Undated prices.");
    for (const [kind, extra] of [["number", {}], ["activity", {}], ["mirror", {}], ["heartbeat", {}], ["bars", { measure: "total" }]] as const) expect(html(kind, [], [], extra), kind).not.toContain("prices.");
  });
});

describe("no history read", () => {
  it.each(TOTALS)("%s says no history is read when no folder is, never 0 or $0.00", (kind, extra) => {
    for (const [folders, says] of [[null, MESSAGE], [[], MESSAGE], [[{ ...CLAUDE, enabled: false }], UNTICKED]] as const) {
      const out = html(kind, folders as DataFolder[] | null, [], extra);
      expect(out, `folders ${JSON.stringify(folders)}`).toContain(says);
      expect(out).not.toContain("$0.00");
    }
  });

  it("charts and the heartbeat say the same, not that no usage was recorded", () => {
    for (const kind of ["activity", "heartbeat", "table"] as const) {
      const out = html(kind, [], []);
      expect(out, kind).toContain(MESSAGE);
      expect(out, kind).not.toContain("No recorded usage");
    }
  });

  it("Limits says in plain words that no tool with plan limits is on this computer", () => {
    expect(html("limits", [], [])).toContain(">No tool with plan limits is on this computer yet. The Limits page has the install links.<");
    expect(html("limits", [], [], { tool: "codex" })).toContain(">Codex is not on this computer yet. The Limits page has the install links.<");
  });

  it("a read folder with records outside the range shows measured zeros", () => {
    const old = [rec(40)];
    expect(html("kpis", [CLAUDE], old)).not.toContain(MESSAGE);
    expect(html("kpis", [CLAUDE], old)).toContain("No change");
    expect(html("number", [CLAUDE], old, { measure: "cost" })).toContain("No change");
    expect(html("activity", [CLAUDE], old)).toContain("No recorded usage past 7 days.");
  });

  it("a read folder with no records at all shows measured zeros too", () => {
    expect(html("kpis", [CLAUDE], [])).not.toContain(MESSAGE);
    expect(html("kpis", [CLAUDE], [])).toContain("No change");
  });

  it("a read folder with records in the range shows them", () => {
    const now = [rec(1), rec(40)];
    const out = html("kpis", [CLAUDE], now);
    expect(out).not.toContain(MESSAGE);
    expect(out).toContain("New");
    expect(html("activity", [CLAUDE], now)).not.toContain("No recorded usage");
  });

  it("no unpriced note shows under the message, as right after every folder is unticked", () => {
    const left = [rec(1, "muse-x")];
    expect(html("activity", [CLAUDE], left, { measure: "cost" })).toContain("1 unpriced response not included");
    const out = html("activity", [], left, { measure: "cost" });
    expect(out).toContain(MESSAGE);
    expect(out).not.toContain("unpriced");
  });
});
