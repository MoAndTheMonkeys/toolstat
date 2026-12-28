// What the page can ask for that runs a tool or calls out: nothing of it happens before Start, whatever the page asks.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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

it("contacts no hub and keeps no key before Start", async () => {
  room = new Room();
  const app = await room.start(), { HubConnection } = await import("../src/main/limits/hub-connection");
  const connect = vi.spyOn(HubConnection.prototype, "connect").mockResolvedValue({ ok: true, accounts: 1 });
  expect(await app.ask("app:hub:save", "https://hub.example", "a made-up key", "1")).toEqual({ ok: false, reason: "Press Start first." });
  expect(connect).not.toHaveBeenCalled();
  await app.ask("app:setSettings", { folders: [] });
  expect(await app.ask("app:hub:save", "https://hub.example", "a made-up key", "2")).toEqual({ ok: true, accounts: 1 });
  connect.mockRestore();
});

it("a press on refresh asks a newly found tool from every folder it has, also when none is its usual one", async () => {
  room = new Room();
  const second = join(room.home, ".claude-second");
  mkdirSync(join(second, "projects"), { recursive: true });
  writeFileSync(join(second, ".credentials.json"), "{}");
  writeFileSync(join(room.data, "settings.json"), JSON.stringify({ folders: [{ path: join(second, "projects"), kind: "claude", enabled: true }] }));
  const app = await room.start(), claude = async () => Object.values((await app.snapshot()).limits).filter((l) => l.tool === "claude").map((l) => [l.source.replace(/@.+/, "@other"), l.lastAttempt?.state.kind]);
  await vi.waitFor(async () => expect(await claude()).toEqual([["claude@other", "not-found"]]), { timeout: 5000 });
  room.tool("claude", version, version);
  await app.ask("app:rescan");
  await vi.waitFor(async () => expect(await claude()).toEqual([["claude@other", "error"]]), { timeout: 5000 }); // asked: this stand-in only knows its version
});
