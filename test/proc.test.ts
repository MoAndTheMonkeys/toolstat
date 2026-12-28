import { mkdtempSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { childEnv, spawnJson, toolEnv } from "../src/main/limits/proc";
import { run } from "../src/main/tools";
import { alive, allGone } from "./processes";

const taskkill = vi.hoisted(() => ({ failures: 0 }));
vi.mock("node:child_process", async (load) => {
  const cp = await load<typeof import("node:child_process")>();
  const execFile = (file: string, ...rest: any[]) => {
    if (file !== "taskkill" || taskkill.failures === 0) return (cp.execFile as Function)(file, ...rest);
    taskkill.failures--;
    setImmediate(() => rest[rest.length - 1](Object.assign(new Error("taskkill failed"), { code: 1 }), "", ""));
  };
  return { ...cp, execFile };
});

const FAKE = join(__dirname, "fakes", process.platform === "win32" ? "codex-grandchild.cmd" : "codex-grandchild");
let dirs: string[] = [];
let pids: number[] = [];
afterEach(async () => {
  taskkill.failures = 0;
  for (const pid of pids.filter(alive)) process.kill(pid, "SIGKILL");
  for (const d of dirs) await rm(d, { recursive: true, force: true, maxRetries: 5 });
  dirs = []; pids = [];
});

it.runIf(process.platform === "win32")("a mixed-case launcher variable cannot override the chosen Windows account", () => {
  const launcher = join(tmpdir(), "launcher");
  vi.stubEnv("Claude_Config_Dir", launcher);
  try {
    const homes = (dir?: string) => Object.entries(toolEnv("claude", FAKE, dir)).filter(([k]) => k.toUpperCase() === "CLAUDE_CONFIG_DIR").map(([, v]) => v);
    expect(homes()).toEqual([]);
    expect(homes("work")).toEqual(["work"]);
  } finally { vi.unstubAllEnvs(); }
});

describe("stopping a tool ends every process it started", () => {
  it("a version check that times out stops the shim, tool and grandchild", async () => {
    const d = mkdtempSync(join(tmpdir(), "toolstat-proc-")), log = join(d, "version.txt");
    dirs.push(d);
    const result = await run(FAKE, ["--version"], { timeout: 1500, env: childEnv(FAKE, { FAKE_MODE: "hang", FAKE_LOG: log }) });
    const [, tool, grandchild] = readFileSync(log, "utf8").match(/PID (\d+) GRANDCHILD (\d+)/)!.map(Number);
    pids = [tool, grandchild];
    expect(result).toBeNull();
    await allGone(pids);
  });

  it.each([
    ["a grandchild that ends with the tool", "rows", false],
    ["a grandchild that outlives the first kill", "outlive", false],
    ["a grandchild that outlives the first kill, after the check is cancelled", "outlive", true],
  ])("%s", async (_, mode, cancel) => {
    const d = mkdtempSync(join(tmpdir(), "toolstat-proc-"));
    dirs.push(d);
    const ac = new AbortController();
    const p = spawnJson(FAKE, ["app-server"], { cwd: d, env: childEnv(FAKE, { FAKE_MODE: mode, FAKE_LOG: join(d, "log.txt") }), signal: ac.signal, name: "Codex" });
    p.send({ id: 1, method: "initialize", params: {} });
    await p.next((m) => m.id === 1, 10_000, "its reply to initialize");
    const [, tool, grandchild] = readFileSync(join(d, "log.txt"), "utf8").match(/PID (\d+) GRANDCHILD (\d+)/)!.map(Number);
    pids = [p.child.pid!, tool, grandchild];
    if (cancel) ac.abort();
    await p.stop();
    await allGone(pids);
  });

  it.skipIf(process.platform !== "win32")("runs taskkill again when the first one fails", async () => {
    const d = mkdtempSync(join(tmpdir(), "toolstat-proc-"));
    dirs.push(d);
    const fake = join(__dirname, "fakes", "claude.cmd");
    const p = spawnJson(fake, [], { cwd: d, env: childEnv(fake, { FAKE_MODE: "ignore-term", FAKE_LOG: join(d, "log.txt") }), name: "Claude Code" });
    p.send({ type: "control_request", request_id: "1", request: { subtype: "initialize" } });
    await p.next((m) => m.type === "control_response", 10_000, "its startup reply");
    pids = [p.child.pid!, Number(readFileSync(join(d, "log.txt"), "utf8").match(/PID (\d+)/)![1])];
    taskkill.failures = 1;
    await p.stop();
    expect(taskkill.failures).toBe(0);
    await allGone(pids);
  });
});
