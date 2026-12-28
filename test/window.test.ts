// The window's ways back.
import { afterEach, expect, it, vi } from "vitest";
import { Room } from "./shell";

let room: Room;
afterEach(async () => { vi.useRealTimers(); await room.leave(); });
const crash = { reason: "crashed", exitCode: 5 };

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
