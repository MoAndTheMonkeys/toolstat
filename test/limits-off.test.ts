import { signIns } from "./sign-ins";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { emptyScope, newElement } from "../src/shared/dashboards";
import { hideWindows } from "../src/shared/limit-rows";
import { NO_UPDATE, DEFAULT_SETTINGS, sourceTool, TOOL_IDS, type AppSnapshot, type HubAccount, type LimitSourceId, type LimitToolId, type LimitWindow, type ToolLimitStatus } from "../src/shared/types";

(globalThis as any).window = { toolstat: {}, matchMedia: () => ({ matches: true }) };
const { LimitsView } = await import("../src/renderer/src/views/Limits");
const { Widget } = await import("../src/renderer/src/dash/Dashboard");
const { SettingsView } = await import("../src/renderer/src/views/Settings");

const NOW = 1_800_000_000_000;
const win = (id: string, label: string): LimitWindow => ({ id, label, usedPercent: 30, resetsAt: NOW + 3600e3, windowMins: 300 });
const WINDOWS: Partial<Record<LimitToolId, LimitWindow[]>> = {
  claude: [win("session:0", "Session (5 hours)"), win("weekly_all:1", "Weekly, all models")],
  kimi: [win("kimi:limit5h", "Session (5 hours)"), win("kimi:limit7d", "Weekly")],
};
const KIMI_OFF = ["kimi/kimi:limit5h", "kimi/kimi:limit7d"];
const CLAUDE_OFF = ["claude/session:0", "claude/weekly_all:1"];
const HUB_KIMI: HubAccount = { source: "hub:kimi:kimi-1", tool: "kimi", name: "kimi" };

const status = (source: LimitSourceId, read = true): ToolLimitStatus => {
  const tool = sourceTool(source), windows = WINDOWS[tool];
  const reading = read && windows ? { tool, state: { kind: "rows" as const, windows }, observedAt: NOW - 60e3, toolVersion: null } : null;
  return { tool, source, lastGood: reading, lastAttempt: reading, checking: false, nextCheckAt: null, consecutiveFailures: 0 };
};

const snapshot = (hidden: string[], hub: HubAccount[] = [], unread: LimitSourceId[] = []): AppSnapshot => {
  const sources: LimitSourceId[] = ["claude", "codex", "muse", "grok", "kimi", ...hub.map((a) => a.source)];
  return {
    settings: { ...DEFAULT_SETTINGS, folders: [], hiddenLimits: hidden }, folderCandidates: [], records: [], appVersion: "0.0.0", update: NO_UPDATE,
    tools: Object.fromEntries(TOOL_IDS.map((t) => [t, { tool: t, found: true, path: `/bin/${t}`, version: null }])),
    toolAccounts: signIns(),
    limits: Object.fromEntries(sources.map((s) => [s, status(s, !unread.includes(s))])),
    history: { scanning: false, lastScanAt: null, filesDone: 0, filesTotal: 0, skippedLines: 0, errors: [], perFolder: {}, earliest: {}, complete: true },
    prices: { source: "bundled", fetchedAt: 0, lastError: null },
    hub: { url: hub.length ? "https://hub.example:8317" : null, keyLast4: hub.length ? "abcd" : null, accounts: hub, checkedAt: hub.length ? NOW : null, error: null },
  } as unknown as AppSnapshot;
};

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const noop = () => {};
const page = (snap: AppSnapshot) => renderToStaticMarkup(createElement(LimitsView, { snap, now: NOW, refresh: noop, name: (_: string, k: string) => k, color: () => "#888" }));
const widget = (snap: AppSnapshot, tool: LimitToolId | null) => {
  const e = newElement("limits", "7d", { tool });
  const p = { d: { id: "d", name: "D", range: "7d", scope: emptyScope(), elements: [e], updatedAt: 0 }, snap, records: [], now: NOW, name: (_: string, k: string) => k, color: () => "#888", focus: false };
  return renderToStaticMarkup(createElement(Widget, { e, p: p as any, pick: noop, first: true, last: true, onChange: noop, onMove: noop, onRemove: noop }));
};
const settings = (snap: AppSnapshot) => renderToStaticMarkup(createElement(SettingsView, { snap, toast: noop, rescan: async () => ({}) as never, name: (_: string, k: string) => k, color: () => "#888" }));
const lines = (html: string) => [...html.matchAll(/<div class="lrow[^"]*">.*?<\/div>(?=<div class="lrow|<\/section>)/g)].map((m) => text(m[0]).trim());
const kimiLines = (html: string) => lines(html).filter((l) => l.includes("Kimi"));

it("the Limits page says when the next check is, how old its oldest reading is, and that the interval holds only in use", () => {
  const snap = snapshot([]), at = (s: LimitSourceId, ago: number, next: number) => { const st = snap.limits[s]; if (st.lastGood) st.lastGood = { ...st.lastGood, observedAt: NOW - ago * 60e3 }; st.nextCheckAt = NOW + next * 60e3; };
  at("claude", 3, 57); at("kimi", 42, 18);
  for (const s of ["codex", "muse", "grok"] as const) at(s, 1, 59);
  expect(text(page(snap))).toContain("Next limit check in 18m. The oldest reading here is from 42 min ago. Limits are checked every 5 min while you use this window, less often in the background.");
});

describe("a Limits source with every row turned off", () => {
  it("draws no line on the Limits page, beside a hub line or alone, and the hub's lines stay", () => {
    const beside = page(snapshot(KIMI_OFF, [HUB_KIMI]));
    expect(beside).not.toContain("All rows hidden");
    expect(beside).not.toContain('aria-label="Check Kimi Code now"');
    expect(beside).toContain('aria-label="Check Kimi Code (Hub · kimi) now"');
    expect(kimiLines(beside)).toHaveLength(2);
    const alone = page(snapshot(KIMI_OFF));
    expect(kimiLines(alone)).toEqual([]);
    expect(alone).not.toContain("All rows hidden");
  });

  it("does the same for a direct Claude Code source that reads rows", () => {
    const html = page(snapshot(CLAUDE_OFF, [HUB_KIMI]));
    expect(html).not.toContain('aria-label="Check Claude Code now"');
    expect(html).not.toContain("All rows hidden");
    expect(kimiLines(html)).toHaveLength(4);
  });

  it("draws no line in the Limits widget either", () => {
    const html = widget(snapshot(KIMI_OFF, [HUB_KIMI]), "kimi");
    expect(text(html)).not.toContain("All rows hidden");
    expect(kimiLines(html)).toHaveLength(2);
    expect(kimiLines(html).every((l) => l.includes("Hub · kimi"))).toBe(true);
  });

  it("leaves a widget showing only that tool saying its rows are turned off, not blank", () => {
    expect(text(widget(snapshot(KIMI_OFF), "kimi"))).toContain("Every row here is turned off in Settings, Limits.");
  });

  it("keeps its switches in Settings, off, so it can be turned on again", () => {
    const html = settings(snapshot(KIMI_OFF, [HUB_KIMI]));
    expect(html).toMatch(/<input type="checkbox" aria-label="Show Kimi Code Session \(5 hours\)"\/>/);
    expect(html).toMatch(/<input type="checkbox" aria-label="Show Kimi Code Weekly"\/>/);
    expect(html).toMatch(/<input type="checkbox" aria-label="Show Kimi Code Hub · kimi · Weekly" checked=""\/>/);
  });

  it("is still drawn while it has never been read", () => {
    expect(text(page(snapshot(KIMI_OFF, [], ["kimi"])))).toContain("Kimi Not checked yet");
  });
});

const HUB_CLAUDE: HubAccount = { source: "hub:claude:claude-2", tool: "claude", name: "ada@example.com" };
const ids = (source: LimitSourceId) => WINDOWS[sourceTool(source)]!.map((w) => w.id);
const switchedOff = (source: LimitSourceId, hidden: string[] = []) => hideWindows(hidden, source, ids(source), ids(source), true);
const grown = (snap: AppSnapshot, source: LimitSourceId): AppSnapshot => {
  const st = snap.limits[source], g = st.lastGood!;
  const reading = { ...g, state: { kind: "rows" as const, windows: [...WINDOWS[sourceTool(source)]!, win("weekly_fable:2", "Weekly, Fable")] } };
  return { ...snap, limits: { ...snap.limits, [source]: { ...st, lastGood: reading, lastAttempt: reading } } };
};
const adas = (html: string) => lines(html).filter((l) => l.includes("· ada"));
const claudeLines = (html: string) => lines(html).filter((l) => l.includes("Claude"));

describe("an account switched off in Settings", () => {
  it("draws no line on the Limits page or in the widget, even after it reports a new window", () => {
    const before = snapshot([], [HUB_CLAUDE]);
    expect(adas(page(before))).toHaveLength(2);
    expect(adas(widget(before, "claude"))).toHaveLength(2);
    const later = grown(snapshot(switchedOff(HUB_CLAUDE.source), [HUB_CLAUDE]), HUB_CLAUDE.source);
    for (const html of [page(later), widget(later, "claude"), widget(later, null)]) {
      expect(adas(html)).toEqual([]);
      expect(text(html)).not.toContain("No windows reported");
      expect(claudeLines(html)).toHaveLength(2);
    }
  });

  it("stays off when its windows were unticked one by one", () => {
    const one = hideWindows([], HUB_CLAUDE.source, ids(HUB_CLAUDE.source), ["session:0"], true);
    const all = hideWindows(one, HUB_CLAUDE.source, ids(HUB_CLAUDE.source), ["weekly_all:1"], true);
    expect(adas(page(grown(snapshot(one, [HUB_CLAUDE]), HUB_CLAUDE.source)))).toHaveLength(2);
    expect(adas(page(grown(snapshot(all, [HUB_CLAUDE]), HUB_CLAUDE.source)))).toEqual([]);
  });

  it("leaves out a direct Kimi line beside the hub's, and the hub's Kimi lines stay", () => {
    const later = grown(snapshot(switchedOff("kimi"), [HUB_KIMI]), "kimi");
    for (const html of [page(later), widget(later, "kimi")]) {
      expect(kimiLines(html)).toHaveLength(2);
      expect(kimiLines(html).every((l) => l.includes("Hub · kimi"))).toBe(true);
    }
    expect(text(widget(grown(snapshot(switchedOff("kimi")), "kimi"), "kimi"))).toContain("Every row here is turned off in Settings, Limits.");
  });
});
