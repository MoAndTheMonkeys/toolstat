import { second, signIns } from "./sign-ins";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { NO_UPDATE, DEFAULT_SETTINGS, TOOL_IDS, type AppSnapshot, type LimitSourceId, type LimitState, type LimitWindow, type ToolLimitStatus } from "@shared/types";

import { hideWindows, limitLines, limitSwitches } from "@shared/limit-rows";

(globalThis as any).window = { toolstat: {}, matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }) };
const { SettingsView } = await import("../src/renderer/src/views/Settings");
const { editedFolders } = await import("../src/renderer/src/Folders");
const { ToolLimits } = await import("../src/renderer/src/views/Limits");

const win = (id: string, label: string): LimitWindow => ({ id, label, usedPercent: 10, resetsAt: null, windowMins: null });
const rows = (source: LimitSourceId, ...windows: LimitWindow[]): ToolLimitStatus => {
  const reading = { tool: "claude" as const, state: { kind: "rows" as const, windows }, observedAt: 1, toolVersion: null };
  return { tool: "claude", source, lastGood: reading, lastAttempt: reading, checking: false, nextCheckAt: null, consecutiveFailures: 0 };
};

const snap = {
  settings: { ...DEFAULT_SETTINGS, folders: [{ path: "/h/.claude/projects", kind: "claude", enabled: true }], colors: { "family:claude": "#ff0000" }, hiddenLimits: ["kimi/kimi:limit5h"] },
  folderCandidates: [{ path: "/h/.codex/sessions", kind: "codex", exists: true }],
  records: [{ model: "model-a" }],
  appVersion: "0.0.0", update: NO_UPDATE,
  tools: Object.fromEntries(TOOL_IDS.map((t) => [t, { tool: t, found: true, path: `/bin/${t}`, version: "1.0" }])),
  toolAccounts: signIns(second("claude")),
  limits: {
    claude: rows("claude", win("session:0", "Session (5 hours)"), win("weekly_all:1", "Weekly, all models")),
    "claude@/h/.claude-second": rows("claude@/h/.claude-second", win("weekly_all:1", "Weekly, all models")),
    codex: rows("codex", win("codex:primary", "Weekly")),
    muse: rows("muse", win("muse:window", "Session"), win("muse:weekly", "Weekly")),
    grok: rows("grok", win("grok:period", "Weekly")),
    kimi: rows("kimi", win("kimi:limit5h", "Session (5 hours)"), win("kimi:limit7d", "Weekly")),
    "hub:claude:a": rows("hub:claude:a", win("session:0", "Session (5 hours)"), win("weekly_all:1", "Weekly, all models"), win("credits", "Usage credits")),
    "hub:kimi:d": rows("hub:kimi:d", win("kimi:limit5h", "Session (5 hours)"), win("kimi:limit7d", "Weekly")),
  },
  hub: { url: "https://hub.example:8317", keyLast4: "abcd", checkedAt: 1, error: null, accounts: [{ source: "hub:claude:a", tool: "claude", name: "ada@example.com" }, { source: "hub:kimi:d", tool: "kimi", name: "kimi" }] },
  history: { scanning: false, lastScanAt: 1, filesDone: 2, filesTotal: 2, skippedLines: 0, errors: [], perFolder: {} },
  prices: { source: "bundled", fetchedAt: 0, lastError: null },
} as unknown as AppSnapshot;

const noop = () => {};
const html = (s = snap) => renderToStaticMarkup(createElement(SettingsView, { snap: s, toast: noop, rescan: async () => ({}) as never, name: (_g: string, k: string) => k, color: () => "#888888" }));

const text = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const attr = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

function controls(markup: string): string[] {
  const out: string[] = [];
  for (const m of markup.matchAll(/<(button|select|summary|a)\b([^>]*)>(.*?)<\/\1>/gs)) out.push(`${m[1]}:${text(attr(m[2], "aria-label") ?? m[3])}`);
  const labelled = new Set<string>();
  for (const m of markup.matchAll(/<label\b[^>]*>(.*?)<\/label>/gs)) {
    for (const i of m[1].matchAll(/<input\b([^>]*)>/g)) if (!attr(i[1], "aria-label")) { out.push(`${attr(i[1], "type") ?? "text"}:${text(m[1])}`); labelled.add(i[0]); }
  }
  for (const i of markup.matchAll(/<input\b([^>]*)>/g)) if (!labelled.has(i[0])) out.push(`${attr(i[1], "type") ?? "text"}:${text(attr(i[1], "aria-label") ?? "?")}`);
  return out.sort();
}

/** Every control Settings shows for this fixture. */
const CONTROLS = [
  "button:15 min", "button:30 min", "button:5 min", "button:60 min",
  "button:Aurora", "button:Check again", "button:Check for updates", "button:Comfortable", "button:Compact", "button:Copy diagnostics", "button:Dark", "button:Full", "button:Gradient", "button:Light",
  "button:Open logs folder", "button:Read folders again", "button:Reduced",
  "button:Remove", "button:Remove /h/.claude/projects", "button:Remove /h/.codex/sessions", "button:Replace…",
  "button:Reset all colours", "button:Save folders", "button:Search a folder or drive…", "button:Solid", "button:System", "button:System", "button:Undo changes",
  "checkbox:Claude Code history /h/.claude/projects",
  "checkbox:Codex history /h/.codex/sessions",
  "checkbox:Project icons",
  "checkbox:Show Claude Code Hub · ada@example.com · Session (5 hours)", "checkbox:Show Claude Code Hub · ada@example.com · Usage credits", "checkbox:Show Claude Code Hub · ada@example.com · Weekly, all models",
  "checkbox:Show Claude Code Main · Session (5 hours)", "checkbox:Show Claude Code Main · Weekly, all models", "checkbox:Show Claude Code Second · Weekly, all models",
  "checkbox:Show Codex Weekly", "checkbox:Show Grok Weekly",
  "checkbox:Show Kimi Code Hub · kimi · Session (5 hours)", "checkbox:Show Kimi Code Hub · kimi · Weekly", "checkbox:Show Kimi Code Session (5 hours)", "checkbox:Show Kimi Code Weekly",
  "checkbox:Show Muse Code Session", "checkbox:Show Muse Code Weekly", "checkbox:Start when you sign in",
  "color:Antigravity", "color:Claude", "color:Codex", "color:Grok", "color:Hermes", "color:Kimi", "color:Muse", "color:OpenCode", "color:model-a",
  "select:What this folder holds", "summary:Model colours (1)",
];

const count = (xs: string[]) => xs.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map<string, number>());
const input = (markup: string, label: string) => new RegExp(`<input[^>]*aria-label="${label}"[^>]*>`).exec(markup)?.[0];

it("shows every control in the list, each at least as often as listed", () => {
  const now = count(controls(html()));
  const missing = [...count(CONTROLS)].filter(([c, n]) => (now.get(c) ?? 0) < n).map(([c]) => c);
  expect(missing).toEqual([]);
});

it("shows one section at a time, each reachable from the section list", () => {
  const markup = html();
  const nav = /<nav[^>]*aria-label="Settings sections"[^>]*>(.*?)<\/nav>/s.exec(markup)![1];
  const targets = [...nav.matchAll(/aria-controls="([^"]+)"/g)].map((m) => m[1]);
  const sections = [...markup.matchAll(/<section([^>]*)>/g)].map((m) => ({ id: attr(m[1], "id"), hidden: / hidden=""/.test(m[1]) }));
  expect(text(nav)).toBe("Limits Accounts Appearance Data Window and keys Privacy and logs");
  expect(sections.map((s) => s.id)).toEqual(targets);
  expect(sections.filter((s) => !s.hidden).map((s) => s.id)).toEqual(["set-limits"]);
  expect(/<button[^>]*aria-current="page"[^>]*>Limits</.test(nav)).toBe(true);
});

it("gives each account one switch, so a direct Kimi line and a hub Kimi account stay apart", () => {
  const markup = html();
  expect(input(markup, "Show Kimi Code This computer")).toContain('checked=""');
  expect(input(markup, "Show Kimi Code Session \\(5 hours\\)")).not.toContain("checked");
  expect(input(markup, "Show Kimi Code Hub · kimi")).toContain('checked=""');
  expect(input(markup, "Show Claude Code Hub · ada@example.com")).toContain('checked=""');
  expect(input(markup, "Show Muse Code")).toContain('checked=""');
});

it("lists the six sections, with the open one marked current", () => {
  const nav = /<nav[^>]*aria-label="Settings sections"[^>]*>(.*?)<\/nav>/s.exec(html())![1];
  const items = [...nav.matchAll(/<li>(.*?)<\/li>/gs)].map((m) => m[1]);
  expect(nav.startsWith("<ul>")).toBe(true);
  expect(items.map(text)).toEqual(["Limits", "Accounts", "Appearance", "Data", "Window and keys", "Privacy and logs"]);
  expect(items.filter((i) => i.includes('aria-current="page"')).map(text)).toEqual(["Limits"]);
});

const mixedSwitch = (markup: string, label: string) => new RegExp(`<label class="switch mixed"><input[^>]*aria-label="${label}"`).test(markup);

it("shows an account's switch as mixed while only some of its windows are hidden", () => {
  const markup = html();
  expect(mixedSwitch(markup, "Show Kimi Code This computer")).toBe(true);
  expect(mixedSwitch(markup, "Show Kimi Code Hub · kimi")).toBe(false);
  expect(mixedSwitch(markup, "Show Muse Code")).toBe(false);
});

const HUB = "hub:claude:a";
const grown = (hiddenLimits: string[]) => ({ ...snap, settings: { ...snap.settings, hiddenLimits }, limits: { ...snap.limits, [HUB]: rows(HUB, win("session:0", "Session (5 hours)"), win("weekly_all:1", "Weekly, all models"), win("credits", "Usage credits")) } }) as AppSnapshot;
const limitsText = (s: AppSnapshot) => text(renderToStaticMarkup(createElement(ToolLimits, { snap: s, id: "claude", source: HUB, account: "Hub · ada@example.com", now: 2 })));

it("an account switched off stays off in Settings when it reports a new window later", () => {
  const ids = ["weekly_all:1", "credits"];
  for (const hidden of [hideWindows([], HUB, ids, ids, true), hideWindows([`${HUB}/credits`], HUB, ids, ["weekly_all:1"], true)]) {
    const markup = html(grown(hidden));
    expect(input(markup, "Show Claude Code Hub · ada@example.com")).not.toContain("checked");
    expect(input(markup, "Show Claude Code Hub · ada@example.com · Session \\(5 hours\\)")).not.toContain("checked");
  }
});

it("a window's own checkbox hides only that window, so a window reported later still shows", () => {
  const later = grown(hideWindows([], HUB, ["weekly_all:1", "credits"], ["credits"], true));
  expect(limitsText(later)).toContain("5 h");
  expect(limitsText(later)).toContain("Weekly");
  expect(limitsText(later)).not.toContain("Credits");
  expect(mixedSwitch(html(later), "Show Claude Code Hub · ada@example.com")).toBe(true);
});

it("an account's switch turns all its windows off or on, and keeps other rows as they were", () => {
  const ids = ["kimi:limit5h", "kimi:limit7d"];
  const view = (hiddenLimits: string[]) => html({ ...snap, settings: { ...snap.settings, hiddenLimits } } as AppSnapshot);
  const off = hideWindows(["codex/codex:primary", "kimi/kimi:limit5h"], "kimi", ids, ids, true);
  expect(off).toContain("codex/codex:primary");
  expect(input(view(off), "Show Kimi Code This computer")).not.toContain("checked");
  expect(hideWindows(off, "kimi", ids, ids, false)).toEqual(["codex/codex:primary"]);
  expect(hideWindows(["kimi/kimi:limit5h", "kimi/kimi:limit7d"], "kimi", ids, ids, false)).toEqual([]);
  const weeklyBack = view(hideWindows(off, "kimi", ids, ["kimi:limit7d"], false));
  expect(input(weeklyBack, "Show Kimi Code Weekly")).toContain('checked=""');
  expect(input(weeklyBack, "Show Kimi Code Session \\(5 hours\\)")).not.toContain("checked");
});

const answered = (source: LimitSourceId, state: LimitState): ToolLimitStatus => ({ tool: source, source, lastGood: null, lastAttempt: { tool: source, state, observedAt: 1, toolVersion: null }, checking: false, nextCheckAt: null, consecutiveFailures: 0 }) as ToolLimitStatus;
const bare = { ...snap, hub: { ...snap.hub, accounts: [] }, settings: { ...snap.settings, hiddenLimits: [] }, limits: {
  claude: answered("claude", { kind: "no-limits", detail: "x" }),
  "claude@/h/.claude-second": answered("claude@/h/.claude-second" as LimitSourceId, { kind: "signed-out", detail: "x" }),
  codex: snap.limits.codex,
  muse: answered("muse", { kind: "no-limits", detail: "x", transient: true }),
  grok: answered("grok", { kind: "error", detail: "x" }),
  kimi: { ...answered("kimi", { kind: "not-found" }), lastAttempt: null },
} } as unknown as AppSnapshot;

it("gives every line of the Limits page a switch in Settings, also one with no reading", () => {
  expect(limitSwitches(bare).flatMap((g) => g.lines.map((l) => l.source))).toEqual(limitLines(bare).map((l) => l.source));
  const markup = html(bare), section = text(/<section id="set-limits".*?<\/section>/s.exec(markup)![0]);
  for (const label of ["Claude Code Main", "Claude Code Second", "Codex Weekly", "Muse Code", "Grok", "Kimi Code"]) expect(input(markup, `Show ${label}`)).toContain('checked=""');
  for (const said of ["Main No plan limits reported", "Second Signed out", "Muse Code No plan limits reported", "Grok Couldn't read", "Kimi Code Not checked yet"]) expect(section).toContain(said);
  expect(section).not.toContain("Provisional");
});

it("keeps an account in its place with its name after it is turned off", () => {
  const { claude: _claude, muse: _muse, ...limits } = bare.limits;
  const off = { ...bare, limits, settings: { ...bare.settings, hiddenLimits: ["claude/*", "muse/*"] } } as AppSnapshot;
  const names = (s: AppSnapshot) => limitSwitches(s).map((g) => [g.tool, ...g.lines.map((l) => l.name)]);
  expect(names(off)).toEqual(names(bare));
  expect(input(html(off), "Show Claude Code Main")).not.toContain("checked");
  expect(input(html(off), "Show Muse Code")).not.toContain("checked");
  expect(input(html(off), "Show Claude Code Second")).toContain('checked=""');
});

it("lists each tool's sign-in under Accounts, not only the tools with two", () => {
  const section = text(/<section id="set-accounts".*?<\/section>/s.exec(html(bare))![0]);
  for (const said of ["Claude Code · Main", "Claude Code · Second", "Codex", "Kimi Code"]) expect(section).toContain(said);
  expect(section).not.toContain("Codex · Main");
});

it("keeps a folder Toolstat adds while the person is changing the list", () => {
  const f = (path: string, enabled = true) => ({ path, kind: "claude" as const, enabled }), on = [f("/h/a"), f("/h/b")];
  const arrived = [...on, f("/h/new")];
  expect(editedFolders(null, arrived)).toEqual(arrived);
  expect(editedFolders({ on, folders: [f("/h/a", false)] }, arrived)).toEqual([f("/h/a", false), f("/h/new")]);
});
