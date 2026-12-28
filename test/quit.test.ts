import { expect, it, vi } from "vitest";
import { quitWhenSettled } from "../src/main/quit";

const microtasks = async () => { for (let i = 0; i < 50; i++) await null; };
const nextTask = () => new Promise<void>((resolve) => setImmediate(resolve));

it("quits only after the task that asked to quit has ended, even when nothing is left to wait for", async () => {
  const quit = vi.fn();
  const done = quitWhenSettled([Promise.resolve(), Promise.reject(new Error("write failed"))], quit);
  await microtasks();
  expect(quit).not.toHaveBeenCalled();
  await nextTask();
  await done;
  expect(quit).toHaveBeenCalledOnce();
});

it("waits for closing work still in flight", async () => {
  const quit = vi.fn();
  let finish!: () => void;
  const done = quitWhenSettled([new Promise<void>((resolve) => { finish = resolve; })], quit);
  await nextTask();
  expect(quit).not.toHaveBeenCalled();
  finish();
  await done;
  expect(quit).toHaveBeenCalledOnce();
});
