// A long history on a slow disk: the page and its last saved limits come first, the first read of the history after.
import { afterEach, expect, it, vi } from "vitest";
import { Room } from "./shell";

const SLOW_MS = 1500;
let room: Room, waits = 0;
/** The disk's wait keeps the whole process, as it does where Node watches a folder tree. */
const slow = () => { waits++; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, SLOW_MS); };
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, watch: ((...a: Parameters<typeof fs.watch>) => { if (String(a[0]).includes(".claude")) slow(); return fs.watch(...a); }) as typeof fs.watch };
});
afterEach(() => room.leave());

const saved = { codex: { tool: "codex", state: { kind: "rows", windows: [{ id: "primary", label: "5-hour limit", usedPercent: 42, resetsAt: 1, windowMins: 300 }] }, observedAt: 1, toolVersion: "0.170.0" } };
async function open() {
  room = new Room({ "limits.json": saved });
  room.session("one");
  const { writeFileSync } = await import("node:fs");
  writeFileSync(`${room.data}/settings.json`, JSON.stringify({ folders: [{ path: room.projects, kind: "claude", enabled: true }] }));
  waits = 0;
  return room.start();
}

it("answers the page with the saved limits before the first read of the history starts", async () => {
  const t0 = performance.now(), app = await open();
  app.windows[0].happen("focus"); // a new window takes the focus at once
  const s = await app.snapshot();
  expect(performance.now() - t0).toBeLessThan(SLOW_MS);
  expect(s.limits.codex.lastGood?.state).toEqual(saved.codex.state);
  await new Promise((r) => setTimeout(r, 500)); // the page draws what it was given
  expect(waits).toBe(0);
  expect((await app.snapshot()).history).toMatchObject({ scanning: false, complete: false });
  void app.ask("app:shown");
  await vi.waitFor(async () => expect((await app.snapshot()).history).toMatchObject({ complete: true, filesTotal: 1 }), { timeout: 8000, interval: 100 });
});

it("reads the history all the same when the page never says it has drawn, as in a covered window", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], now: Date.now() });
  const app = await open();
  await app.snapshot();
  vi.advanceTimersByTime(10_000);
  vi.useRealTimers();
  await vi.waitFor(async () => expect((await app.snapshot()).history).toMatchObject({ complete: true, filesTotal: 1 }), { timeout: 8000, interval: 100 });
});
