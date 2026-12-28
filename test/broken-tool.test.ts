// One tool's program that this computer cannot run: an install that stopped halfway, or a file for another processor.
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { Room } from "./shell";

let room: Room;
afterEach(async () => { vi.doUnmock("../src/main/user-env"); await room.leave(); });

it("does not stop the other tools' limits from being read", async () => {
  room = new Room({ "settings.json": { folders: [] } });
  room.tool("claude", "echo 2.1.400", "echo 2.1.400");
  const broken = join(room.home, "bin", process.platform === "win32" ? "grok.exe" : "grok");
  writeFileSync(broken, "\x7fnot a program");
  chmodSync(broken, 0o755);
  const app = await room.start();
  await vi.waitFor(async () => {
    const s = await app.snapshot();
    expect(s.tools.claude).toMatchObject({ found: true, version: "2.1.400" });
    expect(s.tools.grok).toMatchObject({ found: true, version: null });
    expect(s.limits.claude.lastAttempt).not.toBeNull();
  }, { timeout: 8000, interval: 200 });
});

it("nor does a computer that does not allow the shell that knows the person's variables", async () => {
  // What Node throws at once when a policy blocks PowerShell.
  vi.doMock("../src/main/user-env", () => ({ readUserEnv: async () => { throw Object.assign(new Error("spawn UNKNOWN"), { code: "UNKNOWN" }); } }));
  room = new Room({ "settings.json": { folders: [] } });
  room.tool("claude", "echo 2.1.400", "echo 2.1.400");
  const app = await room.start();
  await vi.waitFor(async () => expect((await app.snapshot()).tools.claude).toMatchObject({ found: true, version: "2.1.400" }), { timeout: 8000, interval: 200 });
});
