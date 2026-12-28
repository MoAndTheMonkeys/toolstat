// The main process itself, with Electron stood in, stand-in tools on PATH and a stand-in home.
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { TOOL_IDS, TOOLS } from "../src/shared/tool-table";
import type { WireSnapshot } from "../src/shared/types";
import { ask, paths, quitApp } from "./electron";

const win = process.platform === "win32", keep = { ...process.env };
const home = mkdtempSync(join(tmpdir(), "toolstat-start-")), ranDir = join(home, "ran");
// One file per tool: cmd.exe drops a line when two tools append to one file at once.
const ran = () => readdirSync(ranDir);
const fetched = vi.fn(async () => { throw new Error("offline"); });

vi.mock("electron", async () => (await import("./electron")).electron);

beforeAll(async () => {
  const bin = join(home, "bin");
  mkdirSync(bin, { recursive: true });
  mkdirSync(ranDir);
  for (const t of TOOL_IDS) {
    const file = join(bin, TOOLS[t].command + (win ? ".cmd" : ""));
    // Claude Code answers its limits, from any folder with the same account.
    const fake = join(__dirname, "fakes", "claude"), answer = t !== "claude" ? "" : `${win ? 'if not "%1"=="--version"' : '[ "$1" = "--version" ] ||'} "${process.execPath}" "${fake}"`;
    writeFileSync(file, win ? `@echo off\r\necho ran>"${join(ranDir, TOOLS[t].command)}"\r\n${answer}\r\n` : `#!/bin/sh\necho ran > "${join(ranDir, TOOLS[t].command)}"\n${answer}\n`);
    chmodSync(file, 0o755);
  }
  const project = join(home, ".claude", "projects", "p");
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, "s.jsonl"), JSON.stringify({ type: "assistant", timestamp: "2026-12-01T10:00:00.000Z", requestId: "r", uuid: "u", cwd: "/p", message: { id: "m", model: "claude-opus-5", usage: { input_tokens: 5, output_tokens: 7 } } }) + "\n");
  for (const k of Object.keys(process.env)) if (k.toUpperCase() === "PATH" || TOOL_IDS.some((t) => TOOLS[t].homeVar === k)) delete process.env[k];
  Object.assign(process.env, { PATH: [bin, win ? join(keep.SystemRoot ?? "C:\\Windows", "System32") : "/bin"].join(delimiter), HOME: home, USERPROFILE: home, APPDATA: join(home, "roaming"), LOCALAPPDATA: join(home, "local"), TOOLSTAT_KEEP_ENV: "1", FAKE_EMAIL: "one@example.com" });
  vi.stubGlobal("fetch", fetched);
  paths.set("appData", join(home, "data"));
  await import("../src/main/index");
});
afterAll(async () => {
  await quitApp();
  for (const k of Object.keys(process.env)) delete process.env[k];
  Object.assign(process.env, keep);
  await rm(home, { recursive: true, force: true, maxRetries: 5 });
});

it("runs no tool, reads no history and calls nothing before Start, whatever the page asks; Start then does all three", async () => {
  await new Promise((r) => setTimeout(r, 1000));
  await ask("app:refreshLimits");
  await ask("app:refreshLimits", "claude");
  await ask("app:rescan");
  await ask("app:update:check");
  const before = await ask<WireSnapshot>("app:snapshot");
  expect(TOOL_IDS.filter((t) => before.tools[t]?.found)).toEqual(TOOL_IDS);
  expect(before.limits).toEqual({});
  expect(before.history.filesTotal).toBe(0);
  expect(ran()).toEqual([]);
  expect(fetched).not.toHaveBeenCalled();

  await ask("app:setSettings", { folders: [{ path: join(home, ".claude", "projects"), kind: "claude", enabled: true }], hiddenLimits: ["codex/*"] });
  await vi.waitFor(async () => {
    expect(new Set(ran())).toEqual(new Set(TOOL_IDS.map((t) => TOOLS[t].command)));
    const after = await ask<WireSnapshot>("app:snapshot");
    expect(after.history.filesTotal).toBe(1);
    expect(Object.keys(after.limits)).toEqual(["claude", "muse", "grok", "kimi", "antigravity"]);
    expect(after.limits.claude.lastAttempt).not.toBeNull();
  }, { timeout: 15_000, interval: 200 });
  expect(fetched).toHaveBeenCalled();
}, 30_000);

it("an account the person hides does not come back through a second folder on it", async () => {
  const second = join(home, ".claude-second"), snap = () => ask<WireSnapshot>("app:snapshot");
  mkdirSync(join(second, "projects"), { recursive: true });
  writeFileSync(join(second, ".credentials.json"), "{}");
  const folders = [join(home, ".claude", "projects"), join(second, "projects")].map((path) => ({ path, kind: "claude", enabled: true }));
  const claude = async () => Object.keys((await snap()).limits).filter((s) => s.startsWith("claude"));
  await ask("app:setSettings", { folders, hiddenLimits: ["claude/*"] });
  expect((await snap()).toolAccounts.filter((a) => a.tool === "claude")).toHaveLength(2);
  await vi.waitFor(async () => expect(await claude()).toEqual([]), { timeout: 10_000, interval: 100 });
  await ask("app:setSettings", { hiddenLimits: [] });
  expect(await claude()).toHaveLength(2);
}, 30_000);
