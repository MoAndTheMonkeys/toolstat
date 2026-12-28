// A tool used for the first time after Start, with the window left open and nothing pressed.
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { Room } from "./shell";

let room: Room;
afterEach(async () => { vi.useRealTimers(); await room.leave(); });
const real = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The app as Start left it, with `choice` as the person's folders; then a minute passes on its own clock. */
async function aMinuteAfter(choice: object, appears: () => void) {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const app = await room.start();
  await app.snapshot();
  await app.ask("app:setSettings", choice);
  await real(300);
  appears();
  vi.advanceTimersByTime(60e3);
  return app;
}

it("reads a tool's first history folder within a minute, with no press", async () => {
  room = new Room();
  const app = await aMinuteAfter({ folders: [], seenFolders: [] }, () => room.session("first"));
  await vi.waitFor(() => expect(app.sent.some((p) => p.change?.added.length)).toBe(true), { timeout: 5000 });
  const s = await app.snapshot();
  expect(s.settings.folders).toEqual([{ path: room.projects, kind: "claude", enabled: true }]);
});

it("a tool the person left out at Start stays unticked and unread when its first folder appears", async () => {
  room = new Room();
  const app = await aMinuteAfter({ folders: [], seenFolders: ["claude|"] }, () => room.session("first"));
  await real(1000);
  expect(app.sent.some((p) => p.change?.added.length)).toBe(false);
  expect((await app.snapshot()).settings.folders).toEqual([{ path: join(room.home, ".claude", "projects"), kind: "claude", enabled: false }]);
});

it("a tool installed after Start is asked for its limits once it is used, with no press", async () => {
  room = new Room();
  const app = await aMinuteAfter({ folders: [], seenFolders: [] }, () => { room.tool("claude", "echo 2.1.400", "echo 2.1.400"); room.session("first"); });
  await vi.waitFor(async () => {
    const s = await app.snapshot();
    expect(s.tools.claude).toMatchObject({ found: true, version: "2.1.400" });
    expect(s.limits.claude.lastAttempt?.state.kind).toBe("error"); // asked: this stand-in only knows its version
  }, { timeout: 5000, interval: 200 });
});
