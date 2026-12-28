// Files in the data folder that another version of Toolstat wrote, after an update was undone.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { Room } from "./shell";

let room: Room;
afterEach(() => room.leave());

it("opens with the readings it knows when limits.json holds others", async () => {
  const windows = [{ id: "primary", label: "5-hour limit", usedPercent: 42, resetsAt: 1, windowMins: 300 }], good = { tool: "codex", state: { kind: "rows", windows }, observedAt: 1, toolVersion: null };
  room = new Room({ "settings.json": { folders: [] }, "limits.json": { codex: good, grok: { ...good, tool: "grok", state: { kind: "rows", groups: [] } }, kimi: { ...good, tool: "kimi", state: { kind: "rows", windows: [null] } }, muse: "later", antigravity: { tool: "antigravity" } } });
  const { limits } = await (await room.start()).snapshot();
  expect(Object.fromEntries(Object.entries(limits).map(([s, l]) => [s, l.lastGood?.state ?? null]))).toEqual({ claude: null, codex: good.state, muse: null, grok: null, kimi: null, antigravity: null });
});

it("keeps the folders of a tool it does not know yet, ticked or not, for the version that does", async () => {
  const known = { path: "", kind: "claude", enabled: true }, later = [{ path: join("/", "later", "a"), kind: "later-tool", enabled: true }, { path: join("/", "later", "b"), kind: "later-tool", enabled: false }];
  room = new Room();
  known.path = room.projects;
  const { writeFileSync } = await import("node:fs"), saved = () => JSON.parse(readFileSync(join(room.data, "settings.json"), "utf8"));
  writeFileSync(join(room.data, "settings.json"), JSON.stringify({ folders: [known, ...later], seenFolders: later.map((f) => `later-tool|${f.path}`) }));
  const app = await room.start();
  expect((await app.snapshot()).settings.folders).toEqual([known]);
  await app.ask("app:setSettings", { theme: "dark" });
  expect(saved()).toMatchObject({ theme: "dark", folders: [known, ...later] });
  await app.ask("app:setSettings", { folders: [{ ...known, enabled: false }] });
  expect(saved().folders).toEqual([{ ...known, enabled: false }, ...later]);
});
