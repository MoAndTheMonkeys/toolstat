// Starts the main process on a made-up home and data folder of its own, as often as a test needs, with Electron stood in.
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import type { WireSnapshot } from "../src/shared/types";

const win = process.platform === "win32";
/** One Claude Code response, invented. */
export const response = (id: string) => JSON.stringify({ type: "assistant", timestamp: "2026-12-01T10:00:00.000Z", requestId: id, uuid: id, cwd: "/p", message: { id, model: "claude-opus-5", usage: { input_tokens: 5, output_tokens: 7 } } }) + "\n";

export class Room {
  readonly dir = mkdtempSync(join(tmpdir(), "toolstat-shell-"));
  readonly home = join(this.dir, "home");
  readonly data = join(this.dir, "data");
  readonly projects = join(this.home, ".claude", "projects");
  private readonly keep = { ...process.env };
  private running: typeof import("./electron") | null = null;

  constructor(files: Record<string, unknown> = {}) {
    mkdirSync(join(this.home, "bin"), { recursive: true });
    mkdirSync(this.data);
    for (const [name, v] of Object.entries(files)) writeFileSync(join(this.data, name), typeof v === "string" ? v : JSON.stringify(v));
  }

  /** One session of a tool's first history folder. */
  session(id: string, dir = this.projects): void { mkdirSync(join(dir, "p"), { recursive: true }); writeFileSync(join(dir, "p", `${id}.jsonl`), response(id)); }

  /** A stand-in tool: a script for cmd.exe or sh. */
  tool(command: string, onWindows: string, elsewhere: string): void {
    const file = join(this.home, "bin", command + (win ? ".cmd" : ""));
    writeFileSync(file, win ? `@echo off\r\n${onWindows}\r\n` : `#!/bin/sh\n${elsewhere}\n`);
    chmodSync(file, 0o755);
  }

  /** Starts the app; what it answers is the page's side of it. */
  async start() {
    vi.resetModules();
    const e = await import("./electron");
    vi.doMock("electron", () => e.electron);
    Object.assign(process.env, { TOOLSTAT_MADE_UP_HOME: this.home, TOOLSTAT_DATA_DIR: this.data });
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    await import("../src/main/index");
    this.running = e;
    return { ...e, snapshot: () => e.ask<WireSnapshot>("app:snapshot") };
  }

  async stop(): Promise<void> {
    await this.running?.quitApp();
    this.running = null;
  }

  async leave(): Promise<void> {
    await this.stop();
    for (const k of Object.keys(process.env)) delete process.env[k];
    Object.assign(process.env, this.keep);
    await rm(this.dir, { recursive: true, force: true, maxRetries: 5 });
  }
}
