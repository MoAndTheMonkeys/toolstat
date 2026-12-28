// The window: what it fetches, its way back from a crashed page, and a start while the last run is still closing.
import { afterEach, expect, it, vi } from "vitest";
import { Room } from "./shell";

let room: Room;
afterEach(async () => { vi.useRealTimers(); await room.leave(); });
const crash = { reason: "crashed", exitCode: 5 };

it("leaves Electron no spelling language before the first window, so it fetches no dictionary", async () => {
  room = new Room();
  expect((await room.start()).spelling).toEqual([{ languages: [], windows: 0 }]);
});

it("goes out by the system's own way, naming the app alone", async () => {
  room = new Room({ "settings.json": { folders: [] } });
  const app = await room.start();
  await vi.waitFor(() => expect(app.requests).toHaveLength(1), { timeout: 5000 });
  expect(app.requests[0]).toMatchObject({ url: expect.stringMatching(/^https:\/\/raw\.githubusercontent\.com\//), init: { credentials: "omit", headers: { "user-agent": "Toolstat", "accept-language": "*" } } });
});

it("loads a crashed page again, and waits a little before it does so a second time within a minute", async () => {
  room = new Room({ "settings.json": { folders: [] } });
  const app = await room.start(), page = app.windows[0].webContents;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  page.happen("render-process-gone", crash);
  vi.advanceTimersByTime(0);
  expect(page.reloads).toBe(1);
  page.happen("render-process-gone", crash);
  vi.advanceTimersByTime(5000);
  expect(page.reloads, "a page that crashes as it loads must not keep the computer busy").toBe(1);
  vi.advanceTimersByTime(5000);
  expect(page.reloads).toBe(2);
  vi.advanceTimersByTime(60e3);
  page.happen("render-process-gone", crash);
  vi.advanceTimersByTime(0);
  expect(page.reloads).toBe(3);
});

it("opens again when the person starts it while the last run is still closing", async () => {
  room = new Room({ "settings.json": { folders: [] } });
  // A tool that is slow to say its version keeps the app closing for up to five seconds.
  room.tool("claude", "ping -n 4 127.0.0.1 >nul", "sleep 3");
  const app = await room.start();
  await new Promise((r) => setTimeout(r, 300));
  app.windows[0].happen("closed");
  const closed = room.stop();
  app.appEvent("second-instance");
  app.appEvent("second-instance");
  expect(app.windows, "no window in an app that is about to end").toHaveLength(1);
  await closed;
  expect(app.relaunches).toHaveLength(1);
});
