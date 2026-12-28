// A run on made-up data looks at nothing of the computer it runs on: no tool, no sign-in, no history folder.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, relative, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LIMIT_TOOLS, TOOL_IDS, TOOLS } from "@shared/tool-table";
import type { DataFolder } from "@shared/types";
import { fixtureEnv, fixtureSettings, planRun } from "../scripts/measure/fixture.mjs";
import { listHubAccounts } from "../src/main/limits/hub";
import { limitReader } from "../src/main/limits/read";
import { envFolders, findTool, folderCandidates, foldersAtStart, home, madeUpHome, seenTool, testDataDir, toolAccounts } from "../src/main/tools";

const win = process.platform === "win32", keep = { ...process.env };
const root = mkdtempSync(join(tmpdir(), "toolstat-made-up-")), person = join(root, "person"), made = join(root, "made-up"), ran = join(root, "ran");
const inside = (dir: string, path: string) => !relative(dir, path).startsWith("..");
const command = (dir: string, name: string) => {
  const file = join(dir, name + (win ? ".cmd" : ""));
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, win ? `@echo off\r\necho ran>"${ran}"\r\necho 9.9.9\r\n` : `#!/bin/sh\necho ran > "${ran}"\necho 9.9.9\n`);
  chmodSync(file, 0o755);
};

beforeAll(() => {
  // The person's own computer: every tool installed, signed in and with history, in the usual places and where its variable points.
  for (const t of TOOL_IDS) {
    const { command: name, homeVar, history, signIn } = TOOLS[t];
    command(join(person, ".local", "bin"), name);
    if (!homeVar) continue;
    const home = join(person, `my-${t}`);
    for (const h of history) if (h.startsWith("{home}")) mkdirSync(join(home, h.slice("{home}".length)), { recursive: true });
    for (const f of signIn ?? []) { mkdirSync(join(home, f, ".."), { recursive: true }); writeFileSync(join(home, f), "{}"); }
    process.env[homeVar] = home;
  }
  const path = Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  Object.assign(process.env, { HOME: person, USERPROFILE: person, APPDATA: join(person, "roaming"), LOCALAPPDATA: join(person, "local"), PI_CODING_AGENT_SESSION_DIR: join(person, "pi-sessions"), [path]: [join(person, ".local", "bin"), process.env[path]].join(delimiter) });
  mkdirSync(join(made, ".claude", "projects"), { recursive: true });
});
afterAll(async () => {
  for (const k of Object.keys(process.env)) delete process.env[k];
  Object.assign(process.env, keep);
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

describe("a run on made-up data", () => {
  it("would find the person's tools and folders without its made-up home", () => {
    expect(TOOL_IDS.filter((t) => seenTool(t).found)).toEqual(TOOL_IDS);
    expect(envFolders().length).toBeGreaterThan(0);
  });

  it("finds no tool, folder or sign-in of the person's, runs nothing and asks for no limit", async () => {
    Object.assign(process.env, fixtureEnv(made));
    const { folders, seenFolders } = fixtureSettings(made, { folders: { claude: ".claude/projects" } });
    const candidates = folderCandidates(), start = foldersAtStart(folders as DataFolder[], seenFolders, [], candidates, envFolders());
    expect(envFolders()).toEqual([]);
    expect(candidates.map((c) => c.path).filter((p) => !inside(made, p))).toEqual([]);
    expect(start.folders.filter((f) => f.enabled)).toEqual(folders);
    expect(toolAccounts(start.folders).map((a) => a.dir).filter((d) => !inside(made, d))).toEqual([]);
    const tools = Object.fromEntries(await Promise.all(TOOL_IDS.map(async (t) => [t, await findTool(t)] as const)));
    expect(Object.values(tools).filter((t) => t.found)).toEqual([]);
    const read = limitReader({ hub: { listed: Promise.resolve() } as never, ready: async () => {}, wanted: () => true, tool: (t) => tools[t], home: () => undefined, dataDir: join(root, "data"), appVersion: "0", hashKey: () => Buffer.alloc(32), log: { write() {} } as never });
    expect((await Promise.all(LIMIT_TOOLS.map((t) => read(t, new AbortController().signal)))).map((r) => r.state.kind)).toEqual(LIMIT_TOOLS.map(() => "not-found"));
    expect(existsSync(ran)).toBe(false);
  });

  it("keeps its data in the made-up home unless given a folder, never where the person's settings and hub key are", () => {
    delete process.env.TOOLSTAT_DATA_DIR;
    expect([testDataDir(), home()]).toEqual([join(made, "toolstat-data"), made]);
    process.env.TOOLSTAT_DATA_DIR = join(root, "data");
    expect(testDataDir()).toBe(join(root, "data"));
    delete process.env.TOOLSTAT_DATA_DIR;
    process.env.TOOLSTAT_MADE_UP_HOME = "made-up";
    expect([madeUpHome(), testDataDir()]).toEqual([resolve("made-up"), resolve("made-up", "toolstat-data")]);
    delete process.env.TOOLSTAT_MADE_UP_HOME;
    expect([madeUpHome(), testDataDir()]).toEqual([null, null]);
    Object.assign(process.env, fixtureEnv(made));
  });

  it("sends nothing to a hub, even one its settings name", async () => {
    let sent = 0;
    const hub = () => listHubAccounts({ url: "https://hub.example", key: "k" }, async () => { sent++; return { status: 200, json: async () => ({ files: [] }) }; });
    await expect(hub()).rejects.toThrow("A run on made-up data contacts no hub.");
    expect(sent).toBe(0);
    delete process.env.TOOLSTAT_MADE_UP_HOME;
    await hub().catch(() => {});
    expect(sent).toBeGreaterThan(0);
    Object.assign(process.env, fixtureEnv(made));
  });

  it("runs a stand-in tool from the made-up home's own bin folder", async () => {
    command(join(made, "bin"), TOOLS.codex.command);
    expect(await findTool("codex")).toMatchObject({ found: true, version: "9.9.9" });
    expect(inside(made, (await findTool("codex")).path!)).toBe(true);
  });
});

describe("a restart of a driven run", () => {
  const madeUp = planRun({ app: "source", seed: "fixture:fx" }), live = planRun({ app: "source", seed: "ready" }), byHome = planRun({ env: "fx" });

  it("reopens the app, seed and home the run was started with", () => {
    expect(madeUp).toEqual({ app: "source", seed: "fixture:fx", home: resolve("fx") });
    expect(live).toEqual({ app: "source", seed: "ready", home: null });
    expect(byHome).toEqual({ app: "installed", seed: "fresh", home: resolve("fx") });
    for (const run of [madeUp, live, byHome]) expect(planRun({}, run)).toEqual(run);
    expect(planRun({ seed: "fixture:fx" }, madeUp)).toEqual(madeUp);
    expect(planRun({}, { app: "source", seed: "fixture:fx" }), "a run saved before it recorded its home").toEqual(madeUp);
  });

  it("is refused when it would turn a made-up run into a live one, or the other way round", () => {
    expect(() => planRun({ seed: "ready" }, madeUp)).toThrow(/is on made-up data/);
    expect(() => planRun({ seed: "fresh" }, byHome)).toThrow(/is on made-up data/);
    expect(() => planRun({ seed: "fixture:other" }, madeUp)).toThrow(/is on made-up data/);
    expect(() => planRun({ seed: "fixture:fx" }, live)).toThrow(/reads this computer/);
    expect(() => planRun({ env: "fx" }, live)).toThrow(/reads this computer/);
  });

  it("is refused for a run saved before it recorded its home, unless its seed names the home", () => {
    for (const seed of ["fresh", "ready"]) expect(() => planRun({}, { app: "source", seed })).toThrow(/start a new --run/);
  });
});
