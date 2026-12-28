// The main process itself on made-up data, with Electron stood in: it looks only inside its made-up home and leaves this computer's startup list alone.
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { DiscoverReply, WireSnapshot } from "../src/shared/types";
import { fixtureEnv } from "../scripts/measure/fixture.mjs";
import { ask, loginItems, paths, quitApp } from "./electron";

vi.mock("electron", async () => (await import("./electron")).electron);

const keep = { ...process.env }, root = mkdtempSync(join(tmpdir(), "toolstat-made-app-")), person = join(root, "person"), made = join(root, "made-up");
const projects = (home: string) => join(home, ".claude", "projects"), folder = (path: string) => ({ path, kind: "claude", enabled: true });
const inside = [projects(made), join(made, "not-there-yet")], outside = [projects(person), join(made, "link", ".claude", "projects"), `${made}${sep}..${sep}person${sep}.claude${sep}projects`, `${made}-too`];
const read = async () => (await ask<WireSnapshot>("app:snapshot")).settings.folders!.filter((f) => f.enabled).map((f) => f.path);

beforeAll(async () => {
  for (const home of [person, made]) {
    mkdirSync(join(projects(home), "p"), { recursive: true });
    writeFileSync(join(projects(home), "p", "s.jsonl"), JSON.stringify({ type: "assistant", timestamp: "2026-12-01T10:00:00.000Z", requestId: "r", uuid: "u", cwd: "/p", message: { id: "m", model: "claude-opus-5", usage: { input_tokens: 5, output_tokens: 7 } } }) + "\n");
  }
  symlinkSync(person, join(made, "link"), "junction");
  mkdirSync(join(made, "toolstat-data"));
  writeFileSync(join(made, "toolstat-data", "settings.json"), JSON.stringify({ folders: [...inside, ...outside].map(folder), seenFolders: [] }));
  delete process.env.TOOLSTAT_DATA_DIR;
  Object.assign(process.env, { HOME: person, USERPROFILE: person, XDG_CONFIG_HOME: join(person, "config") }, fixtureEnv(made));
  paths.set("appData", join(person, "app-data"));
  vi.stubGlobal("fetch", async () => { throw new Error("offline"); });
  await import("../src/main/index");
});
afterAll(async () => {
  await quitApp();
  for (const k of Object.keys(process.env)) delete process.env[k];
  Object.assign(process.env, keep);
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

it("drops a saved or picked folder outside the made-up home, wherever a link or '..' leads", async () => {
  expect(await read()).toEqual(inside);
  await ask("app:setSettings", { folders: [...outside, ...inside].map(folder) });
  expect(await read()).toEqual(inside);
  for (const path of [person, join(made, "link"), ...outside]) {
    process.env.TOOLSTAT_PICK_FOLDER = path;
    expect(await ask("app:pickFolder"), path).toBeNull();
  }
  process.env.TOOLSTAT_PICK_FOLDER = made;
  expect((await ask<DiscoverReply>("app:pickFolder")).found.map((f) => f.path)).toEqual([projects(made)]);
});

it("never changes this computer's startup list", async () => {
  for (const startAtLogin of [true, false, true]) await ask("app:setSettings", { startAtLogin });
  expect((await ask<WireSnapshot>("app:snapshot")).settings.startAtLogin).toBe(true);
  expect(loginItems).toEqual([]);
  expect(existsSync(join(person, "config"))).toBe(false);
});
