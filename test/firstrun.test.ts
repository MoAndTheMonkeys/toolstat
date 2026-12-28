import { signIns } from "./sign-ins";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { defaultDashboard, loadDashboards } from "@shared/dashboards";
import { join, resolve } from "node:path";
import { TOOLS } from "@shared/tool-table";
import { NO_UPDATE, DEFAULT_SETTINGS, folderKey, TOOL_IDS, withKnownFolders, type AppSnapshot, type DataFolder, type ToolId } from "@shared/types";
import { foldersAtStart } from "../src/main/tools";

(globalThis as any).window = { toolstat: {}, matchMedia: () => ({ matches: true }) };
const { firstChoice, Onboarding } = await import("../src/renderer/src/Folders");
const { SettingsView } = await import("../src/renderer/src/views/Settings");

const candidate = (kind: ToolId, exists = true) => ({ path: `/h/.${kind}`, kind, exists });
const firstScreen = (found: ToolId[], history: ToolId[] = found) => {
  const snap = { tools: Object.fromEntries(TOOL_IDS.map((t) => [t, { tool: t, found: found.includes(t), path: null, version: null }])), folderCandidates: TOOL_IDS.map((t) => candidate(t, history.includes(t))) } as unknown as AppSnapshot;
  return renderToStaticMarkup(createElement(Onboarding, { snap, done: async () => {} }));
};
const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

describe("the first screen", () => {
  it("names what was found, what Start reads and which tools it asks, with every tool ticked and one Start", () => {
    const html = firstScreen(["claude", "codex"], ["claude", "opencode"]), text = words(html);
    expect(text).toContain("Start reads the token counts in the history of Claude Code and OpenCode, and asks Claude Code and Codex for your limits with the sign-in you already have.");
    expect(html.match(/<button[^>]*>Start<\/button>/g)).toHaveLength(1);
    expect(html.match(/type="checkbox" checked=""/g)).toHaveLength(4);
    expect(html).toContain("<details class=\"more obchoose\"><summary>Choose what to read</summary>");
    expect(text).not.toContain("Muse Code");
  });
  it("with no tool found, says so and links every tool's install page and another folder", () => {
    const html = firstScreen([]);
    expect(words(html)).toContain("No coding tool found yet.");
    for (const t of TOOL_IDS) expect(html).toContain(`href="${TOOLS[t].install}"`);
    expect(html).toContain("Look in another folder");
    expect(html).not.toMatch(/>Start</);
  });
});

describe("first run: how limits are read", () => {
  const settingsText = (museFound: boolean, signedOut?: ToolId) => {
    const s = {
      settings: { ...DEFAULT_SETTINGS, folders: [] }, folderCandidates: [], records: [], appVersion: "0.0.0", update: NO_UPDATE,
      tools: Object.fromEntries(TOOL_IDS.map((t) => { const found = t !== "muse" || museFound; return [t, { tool: t, found, path: found ? `/bin/${t}` : null, version: null }]; })),
      toolAccounts: signIns(),
      limits: Object.fromEntries(TOOL_IDS.map((t) => [t, { tool: t, lastGood: null, lastAttempt: t === signedOut ? { tool: t, state: { kind: "signed-out" }, observedAt: 0, toolVersion: null } : null, checking: false, nextCheckAt: null, consecutiveFailures: 0 }])),
      history: { scanning: false, lastScanAt: null, filesDone: 0, filesTotal: 0, skippedLines: 0, errors: [], perFolder: {} },
      prices: { source: "bundled", fetchedAt: 0, lastError: null },
      hub: { url: null, keyLast4: null, accounts: [], checkedAt: null, error: null },
    } as unknown as AppSnapshot;
    const noop = () => {};
    (s.history as any).health = museFound ? {} : { muse: { lines: 3, skipped: 0, unknown: {} } };
    const html = renderToStaticMarkup(createElement(SettingsView, { snap: s, toast: noop, rescan: async () => ({}) as never, name: (_g: string, k: string) => k, color: () => "#888888" }));
    return html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'");
  };
  it("Settings says a missing Muse's limits need Muse's command, and says nothing of it for an installed Muse", () => {
    expect(settingsText(false)).toContain("Its history is read from its files; its limits need its command.");
    expect(settingsText(true)).not.toContain("its limits need its command");
  });
  it("Settings says Antigravity is signed out when agy's limits reply says so, as for the other tools", () => {
    expect(settingsText(true, "antigravity")).toMatch(/Antigravity\s+Signed out/);
    expect(settingsText(true, "codex")).toMatch(/Codex\s+Signed out/);
    expect(settingsText(true)).not.toContain("Signed out");
  });
});

describe("folders offered once", () => {
  const known = [
    { path: "/h/.claude/projects", kind: "claude" as const, exists: true },
    { path: "/h/.claude-second/projects", kind: "claude" as const, exists: true },
    { path: "/h/.hermes", kind: "hermes" as const, exists: true },
    { path: "/h/.pi/agent/sessions", kind: "pi" as const, exists: true },
    { path: "/h/.gemini/antigravity-cli/conversations", kind: "antigravity" as const, exists: true },
    { path: "/h/.t3/userdata/providers/antigravity/p/antigravity-acp/conversations", kind: "antigravity" as const, exists: true },
    { path: "/h/.kimi-code/sessions", kind: "kimi" as const, exists: false },
  ];
  const keys = (fs: { kind: ToolId; path: string }[]) => fs.map(folderKey);
  const restart = (folders: DataFolder[], seen: string[] | null) => foldersAtStart(folders, seen, [], known, []);

  it("a tool never offered is ticked, and a new folder of a tool already offered is added unticked", () => {
    const saved: DataFolder[] = [{ path: "/h/.claude/projects", kind: "claude", enabled: true }];
    const shown = keys([...saved, { path: "/h/.hermes", kind: "hermes" }]);
    expect(withKnownFolders(saved, known, shown).folders).toEqual([
      ...saved,
      { path: "/h/.claude-second/projects", kind: "claude", enabled: false },
      { path: "/h/.pi/agent/sessions", kind: "pi", enabled: true },
      { path: "/h/.gemini/antigravity-cli/conversations", kind: "antigravity", enabled: true },
      { path: "/h/.t3/userdata/providers/antigravity/p/antigravity-acp/conversations", kind: "antigravity", enabled: true },
    ]);
  });

  it("every folder of a tool removed in Settings stays removed after a restart, and Settings starts from what was saved", () => {
    const first = restart([{ path: "/h/.claude/projects", kind: "claude", enabled: true }], [folderKey({ kind: "claude", path: "/h/.claude/projects" })]);
    const kept = first.folders.filter((f) => f.kind !== "antigravity" && f.kind !== "pi");
    const again = restart(kept, first.seen);
    expect(again.folders).toEqual(kept);
    expect(withKnownFolders(kept, known, again.seen).folders).toEqual(kept);
  });

  it("a first run with every folder removed stays empty", () => {
    const offered = withKnownFolders([], known, []);
    expect(offered.folders.every((f) => f.enabled)).toBe(true);
    expect(restart([], offered.seen).folders).toEqual([]);
  });

  it("a tool unticked on the first screen before it has any history stays unticked when its folder appears", () => {
    const first = firstChoice([], [], new Set(["kimi", "hermes"])), path = resolve("/h/.kimi-work/sessions"), env = [{ path, kind: "kimi" as const, enabled: true }];
    expect(first.hiddenLimits).toEqual(["kimi/*"]);
    const later = foldersAtStart(first.folders, first.seenFolders, [], known.map((k) => ({ ...k, exists: true })), env);
    expect(later.folders.filter((f) => f.kind === "kimi" || f.kind === "hermes").map((f) => [f.path, f.enabled])).toEqual([[path, false], ["/h/.hermes", false], ["/h/.kimi-code/sessions", false]]);
    expect(later.folders.find((f) => f.kind === "claude")?.enabled).toBe(true);
  });

  it("a tool the person unticked stays unticked, and a second start changes nothing", () => {
    const saved: DataFolder[] = [{ path: "/h/.claude/projects", kind: "claude", enabled: true }, { path: "/h/.gemini/antigravity-cli/conversations", kind: "antigravity", enabled: false }];
    const once = restart(saved, keys(saved));
    expect(once.folders.filter((f) => f.kind === "antigravity").map((f) => f.enabled)).toEqual([false, false]);
    expect(restart(once.folders, once.seen)).toEqual(once);
  });

  it("an upgrade from a settings file without the record ticks only Pi and Antigravity, and keeps a removed CLAUDE_CONFIG_DIR folder out", () => {
    const saved: DataFolder[] = [{ path: "/h/.claude/projects", kind: "claude", enabled: true }];
    const env = resolve("/h/.claude-work"), envProjects = join(env, "projects");
    const up = foldersAtStart(saved, null, [envProjects], [...known, { path: envProjects, kind: "claude", exists: true }], [{ path: envProjects, kind: "claude", enabled: true }]);
    expect(up.folders.map((f) => [f.kind, f.path, f.enabled])).toEqual([
      ["claude", "/h/.claude/projects", true],
      ["claude", "/h/.claude-second/projects", false],
      ["hermes", "/h/.hermes", false],
      ["pi", "/h/.pi/agent/sessions", true],
      ["antigravity", "/h/.gemini/antigravity-cli/conversations", true],
      ["antigravity", "/h/.t3/userdata/providers/antigravity/p/antigravity-acp/conversations", true],
    ]);
    expect(up.seen).toContain(folderKey({ kind: "claude", path: envProjects }));
  });

  it("the CLAUDE_CONFIG_DIR folder removed with no other Claude folder saved is not added back", () => {
    const env = resolve("/h/.claude-work"), envProjects = join(env, "projects");
    const cands = [{ path: envProjects, kind: "claude" as const, exists: true }];
    const first = foldersAtStart([], [], [], cands, [{ path: envProjects, kind: "claude", enabled: true }]);
    expect(first.folders).toEqual([{ path: envProjects, kind: "claude", enabled: true }]);
    expect(foldersAtStart([], first.seen, [], cands, [{ path: envProjects, kind: "claude", enabled: true }]).folders).toEqual([]);
  });
});

const disk = (v: unknown) => JSON.parse(JSON.stringify(v));

describe("first run: starting dashboard", () => {
  it("the fallback Overview keeps the same id across two launches", () => {
    const [first] = loadDashboards([]), [second] = loadDashboards([]);
    expect(first.name).toBe("Overview");
    expect(second.id).toBe(first.id);
    expect(loadDashboards("damaged")[0].id).toBe(first.id);
  });
  it("an existing profile keeps its saved dashboard ids", () => {
    const saved = disk([defaultDashboard(), defaultDashboard("Mine")]);
    expect(loadDashboards(saved).map((d) => d.id)).toEqual(saved.map((d: { id: string }) => d.id));
  });
});
