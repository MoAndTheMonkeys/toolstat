import { second, signIns } from "./sign-ins";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it } from "vitest";
import { accountHash, readClaudeLimits, withoutOldMain } from "../src/main/limits/claude";
import { limitSources, limitsToSave } from "../src/main/limits/hub";
import { Poller } from "../src/main/limits/poller";
import { accountName, envFolders, historyDirs, toolAccounts, withEnvFolders } from "../src/main/tools";
import { limitLines, sameAccount } from "../src/shared/limit-rows";
import type { AppSnapshot, DataFolder, LimitToolId, LimitReading, LimitSourceId, ToolLimitStatus } from "../src/shared/types";
(globalThis as any).window = { toolstat: {} };
const { ToolLimits } = await import("../src/renderer/src/views/Limits");

const fake = resolve(__dirname, "fakes", process.platform === "win32" ? "claude.cmd" : "claude");
const KEY = randomBytes(32);
let dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "toolstat-acct-")); dirs.push(d); return d; };
afterEach(async () => { for (const d of dirs) await rm(d, { recursive: true, force: true, maxRetries: 5 }); dirs = []; delete process.env.FAKE_MODE; delete process.env.FAKE_LOG; delete process.env.FAKE_EMAIL; });

const accountsOf = (tool: LimitToolId, folders: DataFolder[], exists: (p: string) => boolean) => toolAccounts(folders, exists).filter((a) => a.tool === tool);

it("names a Claude folder after itself", () => {
  expect(accountName("claude", join(homedir(), ".claude"))).toBe("Main");
  expect(accountName("claude", join(homedir(), ".claude-second"))).toBe("Second");
  expect(accountName("claude", "/data/work")).toBe("Work");
});

it("reads the default folder, then each allowed Claude folder that holds a sign-in, once", () => {
  const main = resolve(join(homedir(), ".claude"));
  const second = resolve("/x/.claude-second"), plain = resolve("/x/history-only"), off = resolve("/x/.claude-off");
  const signIn = new Set([main, join(second, ".credentials.json"), join(off, ".claude.json")]);
  const got = accountsOf("claude", [
    { kind: "claude", path: join(main, "projects"), enabled: true },
    { kind: "claude", path: join(second, "projects"), enabled: true },
    { kind: "claude", path: second, enabled: true },
    { kind: "claude", path: plain, enabled: true },
    { kind: "claude", path: off, enabled: false },
    { kind: "codex", path: second, enabled: true },
  ], (p) => signIn.has(p));
  expect(got.map((a) => [a.dir, a.name])).toEqual([[main, "Main"], [second, "Second"]]);
  expect(got[0].source).toBe("claude");
  expect(got[1].source).toMatch(/^claude@[0-9a-f]{12}$/);
  const again = accountsOf("claude", [{ kind: "claude", path: process.platform === "win32" ? second.toUpperCase() : second, enabled: true }], (p) => [...signIn].some((x) => x.toLowerCase() === p.toLowerCase()));
  if (process.platform === "win32") expect(again[1].source).toBe(got[1].source);
});

it("keeps Main on the default folder when the app was started with CLAUDE_CONFIG_DIR, and offers that folder as another account", () => {
  const before = process.env.CLAUDE_CONFIG_DIR, launcher = resolve("/x/.claude-second");
  process.env.CLAUDE_CONFIG_DIR = launcher;
  try {
    const got = accountsOf("claude", [{ kind: "claude", path: join(launcher, "projects"), enabled: true }], (p) => p === join(launcher, ".claude.json") || p === resolve(join(homedir(), ".claude")));
    expect(got.map((a) => [a.dir, a.name])).toEqual([[resolve(join(homedir(), ".claude")), "Main"], [launcher, "Second"]]);
  } finally { if (before == null) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = before; }
});

it("gives two folders with the same name different names", () => {
  const a = resolve("/one/.claude-work"), b = resolve("/two/.claude-work"), home = resolve("/three/.claude");
  const got = accountsOf("claude", [a, b, home].map((path) => ({ kind: "claude" as const, path, enabled: true })), () => true);
  expect(got.map((x) => x.name)).toEqual(["Main", "Work", "Work (two)", "Main (three)"]);
});

it("points Claude Code at another folder only for that folder's read, and keeps a hash of the account, not the email", async () => {
  const d = tmp(), other = join(d, "second");
  mkdirSync(other);
  process.env.FAKE_MODE = "named";
  process.env.FAKE_LOG = join(d, "log.txt");
  process.env.FAKE_EMAIL = "someone@example.com";
  // Whatever folder started Toolstat points at, Main is Claude Code's own default.
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = join(d, "launcher");
  let a, b;
  try {
    a = await readClaudeLimits(fake, d, 45_000, undefined, { hashKey: KEY });
    b = await readClaudeLimits(fake, d, 45_000, undefined, { home: other, hashKey: KEY });
  } finally { if (before == null) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = before; }
  const dirsSeen = readFileSync(join(d, "log.txt"), "utf8").split("\n").filter((l) => l.startsWith("CONFIG_DIR ")).map((l) => l.slice(11));
  expect(dirsSeen).toEqual(["", other]);
  expect(a.state.kind).toBe("rows");
  expect(a.account).toBe(accountHash({ email: "someone@example.com", organization: "Org" }, KEY));
  expect(a.account).not.toBe(accountHash({ email: "someone@example.com", organization: "Org" }, randomBytes(32)));
  expect(a.account).toMatch(/^[0-9a-f]{16}$/);
  expect(JSON.stringify(b)).not.toContain("someone@example.com");
  expect(accountHash({ organization: "Org" }, KEY)).toBeUndefined();
});

it("reads a stand-in folder's own account", async () => {
  const d = tmp(), other = join(d, "second");
  mkdirSync(other);
  writeFileSync(join(other, "fake-account.json"), JSON.stringify({ email: "two@example.com", used: 40 }));
  process.env.FAKE_MODE = "named";
  const r = await readClaudeLimits(fake, d, 45_000, undefined, { home: other, hashKey: KEY });
  expect(r.account).toBe(accountHash({ email: "two@example.com", organization: "Org" }, KEY));
  expect(r.state.kind === "rows" && r.state.windows.find((w) => w.id === "session:0")?.usedPercent).toBe(40);
});

it("adds a new source due at once, drops a removed one, and records an extra folder's readings as Claude Code", async () => {
  const seen: LimitSourceId[] = [];
  let status: Record<LimitSourceId, ToolLimitStatus> = {} as never;
  const p = new Poller({ tools: ["claude"], intervalMin: () => 5, minGapMs: 0, onChange: (s) => (status = s),
    read: async (s) => { seen.push(s); return { state: { kind: "rows", windows: [] }, version: "1", account: s === "claude" ? "aaaa" : "bbbb" }; } });
  p.tick();
  p.setSources(["claude", "claude@/x/two"]);
  await new Promise((r) => setTimeout(r, 20));
  expect(seen.sort()).toEqual(["claude", "claude@/x/two"]);
  expect(status["claude@/x/two"]).toMatchObject({ tool: "claude", source: "claude@/x/two" });
  expect(status["claude@/x/two"].lastGood).toMatchObject({ tool: "claude", account: "bbbb" });
  p.setSources(["claude"]);
  expect(Object.keys(status)).toEqual(["claude"]);
  expect(p.refresh("claude@/x/two")["claude@/x/two"].started).toBe(false);
  await p.stop();
});

const reading = (account?: string): LimitReading => ({ tool: "claude", state: { kind: "rows", windows: [{ id: "session:0", label: "Session (5 hours)", usedPercent: 10, resetsAt: null, windowMins: 300 }] }, observedAt: 0, toolVersion: null, ...(account ? { account } : {}) });
const status = (source: LimitSourceId, r: LimitReading | null): ToolLimitStatus => ({ tool: "claude", source, lastGood: r, lastAttempt: r, checking: false, nextCheckAt: null, consecutiveFailures: 0 });

it.each(["changed", "signed-out"])("drops the previous account's meters when the new check reports %s", async (mode) => {
  const saved = { claude: reading("aaaa") }, initial = { ...saved };
  const p = new Poller({ tools: ["claude"], initial, intervalMin: () => 5, onChange: () => {},
    read: async () => mode === "changed"
      ? { state: { kind: "error", detail: "offline" }, version: null, account: "bbbb" }
      : { state: { kind: "signed-out", detail: "signed out" }, version: null } });
  p.tick();
  await new Promise((r) => setTimeout(r, 10));
  const limits = p.snapshot();
  expect(limits.claude.lastAttempt?.state.kind).toBe(mode === "changed" ? "error" : "signed-out");
  expect(limits.claude.lastGood).toBeNull();
  expect(limitsToSave(limits, saved, () => true).claude).toBeNull();
  p.setSources([]);
  p.setSources(["claude"]);
  expect(p.snapshot().claude.lastGood).toBeNull();
  await p.stop();
});
const snapWith = (other: string | undefined, extra?: Partial<AppSnapshot>) => ({
  toolAccounts: signIns(second("claude")),
  limits: { claude: status("claude", reading("aaaa")), "claude@/h/.claude-second": status("claude@/h/.claude-second", reading(other)) },
  settings: { limitIntervalMin: 5, hiddenLimits: [] },
  ...extra,
}) as unknown as AppSnapshot;

it("shows two Claude accounts with their names, and one account read from two folders once, without a name", () => {
  expect(limitLines(snapWith("bbbb"), "claude")).toEqual([
    { source: "claude", tool: "claude", account: "Main" },
    { source: "claude@/h/.claude-second", tool: "claude", account: "Second" },
  ]);
  const same = snapWith("aaaa");
  expect(sameAccount(same).get("claude@/h/.claude-second")).toBe("Main");
  expect(limitLines(same, "claude")).toEqual([{ source: "claude", tool: "claude" }]);
  expect(limitLines(snapWith(undefined), "claude").map((l) => l.account)).toEqual(["Main", "Second"]);
});

it("shows a duplicate folder again once it answers as signed out, but not after a failed check", () => {
  const src = "claude@/h/.claude-second";
  const snap = snapWith("aaaa");
  const out: LimitReading = { tool: "claude", state: { kind: "signed-out", detail: "x" }, observedAt: 1, toolVersion: null };
  (snap.limits as any)[src].lastAttempt = out;
  expect(sameAccount(snap).has(src)).toBe(false);
  (snap.limits as any)[src].lastAttempt = { ...out, state: { kind: "error", detail: "offline" } };
  expect(sameAccount(snap).get(src)).toBe("Main");
});

it("runs one Claude Code check at a time, the next folder right after", async () => {
  let running = 0, most = 0;
  const seen: LimitSourceId[] = [];
  const p = new Poller({ tools: ["claude", "claude@abc", "codex"], intervalMin: () => 5, minGapMs: 0, onChange: () => {},
    read: async (s) => { seen.push(s); if (s !== "codex") { running++; most = Math.max(most, running); await new Promise((r) => setTimeout(r, 30)); running--; } return { state: { kind: "rows", windows: [] }, version: "1" }; } });
  p.tick();
  await new Promise((r) => setTimeout(r, 10));
  expect([...seen].sort()).toEqual(["claude", "codex"]);
  await new Promise((r) => setTimeout(r, 120));
  expect(seen).toContain("claude@abc");
  expect(most).toBe(1);
  await p.stop();
});

it("tags an account's lines, checks that account alone, and hides rows by the account's own key", () => {
  const src = "claude@/h/.claude-second";
  const draw = (hidden: string[]) => renderToStaticMarkup(createElement(ToolLimits, { snap: snapWith("bbbb", { settings: { limitIntervalMin: 5, hiddenLimits: hidden } } as never), id: "claude", source: src, account: "Second", now: 0, refresh: () => {} }));
  const html = draw([]);
  expect(html).toContain('<span class="lacct">Second</span>');
  expect(html).toContain('aria-label="Check Claude Code (Second) now"');
  expect(draw(["claude/session:0"])).toContain('role="meter"');
  expect(draw([`${src}/session:0`])).not.toContain('role="meter"');
});

it("keeps a removed folder's dying check counted until it ends, and keeps a waiting refresh due through a reschedule", async () => {
  let running = 0, most = 0;
  const p = new Poller({ tools: ["claude", "claude@two", "claude@three"], intervalMin: () => 5, minGapMs: 0, onChange: () => {},
    read: async (_s, signal) => { running++; most = Math.max(most, running); await new Promise<void>((r) => { const t = setTimeout(r, 40); signal.addEventListener("abort", () => setTimeout(() => { clearTimeout(t); r(); }, 20)); }); running--; return { state: { kind: "rows", windows: [] }, version: "1" }; } });
  p.start("claude@two", true);
  p.setSources(["claude", "claude@three"]);
  p.reschedule();
  await new Promise((r) => setTimeout(r, 200));
  expect(most).toBe(1);
  expect(p.snapshot()["claude@three"].lastGood).not.toBeNull();
  await p.stop();
});

it("offers another Claude Code folder in the home folder when it holds history", () => {
  const home = tmp(), keep = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };
  for (const d of [".claude-second/projects", ".claude_work/projects", ".claude-old", ".clauderc-dir/projects"]) mkdirSync(join(home, d), { recursive: true });
  process.env.HOME = process.env.USERPROFILE = home;
  delete process.env.CLAUDE_CONFIG_DIR;
  try {
    const dirs = historyDirs("claude");
    expect(dirs).toEqual(expect.arrayContaining([join(home, ".claude-second", "projects"), join(home, ".claude_work", "projects")]));
    expect(dirs).not.toContain(join(home, ".claude-old", "projects"));
    expect(dirs).not.toContain(join(home, ".clauderc-dir", "projects"));
  } finally {
    for (const [k, v] of Object.entries(keep)) if (v == null) delete process.env[k]; else process.env[k] = v;
  }
});

it("reads Main again after an upgrade instead of showing a reading an older build took from another folder", async () => {
  const old = reading("bbbb"), other = reading("bbbb"), fresh = { ...reading("aaaa"), defaultSignIn: true as const };
  expect(withoutOldMain({ claude: old, "claude@abc": other })).toEqual({ claude: undefined, "claude@abc": other });
  expect(withoutOldMain({ claude: fresh }).claude).toBe(fresh);
  let status: Record<LimitSourceId, ToolLimitStatus> = {} as never;
  const p = new Poller({ tools: ["claude"], intervalMin: () => 5, minGapMs: 0, onChange: (s) => (status = s),
    read: async () => ({ state: { kind: "rows", windows: [] }, version: "1", account: "aaaa", defaultSignIn: true }) });
  p.tick();
  await new Promise((r) => setTimeout(r, 20));
  expect(withoutOldMain({ claude: status.claude.lastGood }).claude).toMatchObject({ account: "aaaa", defaultSignIn: true });
  await p.stop();
});

it.each([["claude", "CLAUDE_CONFIG_DIR", "projects"], ["codex", "CODEX_HOME", "sessions"], ["grok", "GROK_HOME", "sessions"], ["kimi", "KIMI_CODE_HOME", "sessions"]] as const)("%s: ticks the folder %s names once, and reads it as the sign-in it is", (tool, name, sub) => {
  const before = process.env[name], base = `.${tool === "kimi" ? "kimi-code" : tool}`, main = resolve(join(homedir(), base)), dir = resolve(`/x/${base}-work`), path = join(dir, sub);
  const exists = (p: string) => p === path || p === main || p.startsWith(dir + sep) && !p.includes("archived");
  process.env[name] = dir;
  try {
    const env = envFolders(exists).filter((f) => f.kind === tool);
    expect(env).toEqual([{ path, kind: tool, enabled: true }]);
    expect(envFolders(() => false)).toEqual([]);
    const first = withEnvFolders([], [], env);
    expect(first).toEqual({ folders: env, seen: [`${tool}|${path}`] });
    expect(withEnvFolders(first.folders, first.seen, env).folders).toBe(first.folders);
    // Removed later: not added back. Unticked: left unticked.
    expect(withEnvFolders([], first.seen, env).folders).toEqual([]);
    const off = [{ path: dir, kind: tool, enabled: false }];
    expect(withEnvFolders(off, [], env).folders).toBe(off);
    const got = accountsOf(tool, first.folders, exists);
    const id = expect.stringMatching(new RegExp(`^${tool}@[0-9a-f]{12}$`));
    if (tool === "claude") {
      expect(got).toEqual([{ source: tool, tool, dir: main, name: "Main" }, { source: id, tool, dir, name: "Work", fromEnv: true }]);
      // Its own default folder is gone: the folder in use stands alone.
      expect(accountsOf(tool, first.folders, (p) => p !== main && exists(p)).map((a) => a.name)).toEqual(["Work"]);
    } else {
      // The folder the tool's own command uses keeps the plain name that saved readings and hidden rows go by.
      expect(got).toEqual([{ source: tool, tool, dir, name: "Work", fromEnv: true }]);
      expect(accountsOf(tool, [...first.folders, { path: join(main, sub), kind: tool, enabled: true }], () => true)).toEqual([...got, { source: id, tool, dir: main, name: "Main" }]);
    }
    process.env[name] = main;
    expect(envFolders(() => true).filter((f) => f.kind === tool)).toEqual([]);
  } finally { if (before == null) delete process.env[name]; else process.env[name] = before; }
});

it("a hidden account stays hidden when a second folder is on it too, now and after a restart", () => {
  const two = "claude@/x/two" as LimitSourceId, three = "claude@/x/three" as LimitSourceId, kept = { claude: reading("aaaa"), [two]: reading("aaaa"), [three]: reading("bbbb") } as Record<LimitSourceId, LimitReading>;
  const sources = (hidden: string[], from: Partial<Record<LimitSourceId, LimitReading | null>> = kept) => limitSources(["claude", two, three, "codex"], [], hidden, (s) => from[s]?.account);
  expect(sources([])).toEqual(["claude", two, three, "codex"]);
  expect(sources(["claude/*"])).toEqual([three, "codex"]);
  // Hiding the second folder leaves the first, which shows the account.
  expect(sources([`${two}/*`])).toEqual(["claude", three, "codex"]);
  const disk = limitsToSave({ [three]: status(three, kept[three]) } as Record<LimitSourceId, ToolLimitStatus>, kept, () => true);
  expect(sources(["claude/*"], disk)).toEqual([three, "codex"]);
});

it("asks for the Claude plan without the shell's key first, and with the key only when signed out", async () => {
  const d = tmp(), log = join(d, "log.txt");
  Object.assign(process.env, { FAKE_LOG: log, FAKE_MODE: "key-first", ANTHROPIC_API_KEY: "sk-test" });
  try {
    expect((await readClaudeLimits(fake, d)).state.kind).toBe("rows");
    process.env.FAKE_MODE = "key-only";
    expect((await readClaudeLimits(fake, d)).state.kind).toBe("no-limits");
    expect(readFileSync(log, "utf8").match(/KEY=\S*/g)).toEqual(["KEY=", "KEY=", "KEY=set"]);
  } finally { delete process.env.ANTHROPIC_API_KEY; }
});

it("names Orca's own Codex copies after Orca, apart from each other", () => {
  const homes = ["a", "b"].map((n) => resolve(`/data/orca/codex-accounts/${n.repeat(8)}-1111-2222-3333-444444444444/home`));
  const got = accountsOf("codex", homes.map((h) => ({ kind: "codex", path: join(h, "sessions"), enabled: true })), () => true);
  expect(got.map((a) => a.name)).toEqual(["Main", "Orca", "Orca 2"]);
  const lines = (state: LimitReading["state"]) => limitLines({ toolAccounts: got, limits: Object.fromEntries(got.map((a) => [a.source, { ...status(a.source, { ...reading(), state }), tool: "codex" as const, lastGood: null }])) } as unknown as AppSnapshot).map((l) => l.account);
  // Signed out there is Orca's business: only Main asks for a sign-in.
  expect(lines({ kind: "signed-out", detail: "x" })).toEqual([undefined]);
  expect(lines({ kind: "error", detail: "x" })).toEqual(["Main", "Orca", "Orca 2"]);
});

it("one account read from two Codex folders is shown once, and never matched with another tool's", () => {
  const of = (tool: LimitToolId, source: LimitSourceId) => ({ ...status(source, reading("aaaa")), tool });
  const snap = { toolAccounts: signIns(second("codex")), limits: { claude: of("claude", "claude"), codex: of("codex", "codex"), "codex@/h/.codex-second": of("codex", "codex@/h/.codex-second") } } as unknown as AppSnapshot;
  expect([...sameAccount(snap)]).toEqual([["codex@/h/.codex-second", "Main"]]);
  expect(limitLines(snap).map((l) => l.source)).toEqual(["claude", "codex"]);
});

it("draws one account's good reading when the check of its other folder failed", () => {
  const main = "claude" as LimitSourceId, other = "claude@/h/.claude-second" as LimitSourceId, snap = snapWith("aaaa");
  snap.limits[main].lastAttempt = { ...reading("aaaa"), state: { kind: "error", detail: "offline" }, observedAt: 1 };
  expect(limitLines(snap, "claude").map((l) => l.source)).toEqual([other]);
  expect([...sameAccount(snap)]).toEqual([[main, "Second"]]);
  snap.limits[other].lastAttempt = { ...reading("aaaa"), state: { kind: "error", detail: "offline" }, observedAt: 1 };
  expect(limitLines(snap, "claude").map((l) => l.source)).toEqual([main]);
});
