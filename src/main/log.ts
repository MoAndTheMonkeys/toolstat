// Local diagnostics: one JSON line per event in the app's data folder, rotated at 1 MB with 3 old files kept.
// Nothing here leaves the computer. Lines hold timings, outcomes and error text, never usage records or keys.
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";

export type Level = "info" | "warn" | "error";
const MAX = 1024 * 1024, KEEP = 3;
const ISO_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;

export class Log {
  readonly file: string;
  constructor(readonly dir: string) {
    this.file = join(dir, "toolstat.log");
    try { mkdirSync(dir, { recursive: true }); } catch { /* reported on the first write */ }
  }

  write(level: Level, event: string, data: Record<string, unknown> = {}): void {
    try {
      try { if (statSync(this.file).size > MAX) this.rotate(); } catch { /* first write */ }
      // Synchronous so the last lines before a crash or quit are on disk.
      appendFileSync(this.file, JSON.stringify({ ...data, at: new Date().toISOString(), level, event }) + "\n");
    } catch { /* logging never breaks the app */ }
  }

  private rotate(): void {
    for (let i = KEEP - 1; i >= 1; i--) { try { renameSync(`${this.file}.${i}`, `${this.file}.${i + 1}`); } catch { /* not there yet */ } }
    renameSync(this.file, `${this.file}.1`);
  }

  /** The newest `n` entries for "Copy diagnostics", as time, level and event only: their data stays on this computer. */
  entries(n: number): string[] {
    let lines: string[];
    try { lines = readFileSync(this.file, "utf8").trimEnd().split("\n").slice(-n); } catch { return []; }
    return lines.flatMap((l) => {
      try {
        const { at, level, event } = JSON.parse(l);
        return typeof at === "string" && ISO_TIME.test(at) && typeof level === "string" && typeof event === "string" ? [`${at} ${level} ${event}`] : [];
      } catch { return []; }
    });
  }
}

