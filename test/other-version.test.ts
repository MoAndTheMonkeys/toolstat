// Files in the data folder that another version of Toolstat wrote, after an update was undone.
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
