// What the page can ask for that runs a tool or calls out: nothing of it happens before Start, whatever the page asks.
import { afterEach, expect, it, vi } from "vitest";
import { Room } from "./shell";

let room: Room;
afterEach(async () => { vi.doUnmock("../src/main/sign-in"); await room.leave(); });
const version = "echo 2.1.400";

it("opens no terminal on a tool's sign-in before Start, and does after it", async () => {
  const openSignIn = vi.fn(async () => true);
  vi.doMock("../src/main/sign-in", () => ({ openSignIn }));
  room = new Room();
  room.tool("claude", version, version);
  const app = await room.start();
  expect(await app.ask("app:signIn", "claude")).toEqual({ ok: false });
  expect(openSignIn).not.toHaveBeenCalled();
  await app.ask("app:setSettings", { folders: [] });
  expect(await app.ask("app:signIn", "claude")).toEqual({ ok: true });
  expect(openSignIn).toHaveBeenCalledOnce();
});
