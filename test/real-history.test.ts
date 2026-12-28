// Opt-in check against this computer's real history: TS_REAL_UNTIL=<iso> pnpm vitest run test/real-history.test.ts
// Writes per-tool and per-model totals for comparison with scripts/recount.py (an independent recount).
import { writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HistoryDb } from "../src/main/history/db";
import { scan, skippedLines } from "../src/main/history/scan";
import { mergedRecords } from "./merged";

const until = process.env.TS_REAL_UNTIL;

describe.runIf(!!until)("real history", () => {
  it("reads every record", async () => {
    const t0 = Date.now();
    const res = await scan(
      [
        { tool: "claude", dir: join(homedir(), ".claude/projects"), match: (n) => n.endsWith(".jsonl") },
        { tool: "codex", dir: join(homedir(), ".codex/sessions"), match: (n) => n.startsWith("rollout-") && n.endsWith(".jsonl") },
        { tool: "codex", dir: join(homedir(), ".codex/archived_sessions"), match: (n) => n.startsWith("rollout-") && n.endsWith(".jsonl") },
      ],
      new HistoryDb(),
    );
    const ms = Date.now() - t0;
    const cut = Date.parse(until!);
    const tot: Record<string, number[]> = {};
    for (const r of mergedRecords(res.cache)) {
      if (r.ts >= cut) continue;
      for (const k of [r.tool, `${r.tool}|${r.model}`]) {
        const t = (tot[k] ??= [0, 0, 0, 0, 0]);
        t[0]++; t[1] += r.input; t[2] += r.cacheRead ?? 0; t[3] += r.cacheWrite ?? 0; t[4] += r.output;
      }
    }
    writeFileSync(process.env.TS_REAL_OUT ?? "/tmp/toolstat-reader.json", JSON.stringify({ ms, skippedLines: skippedLines(res.cache), errors: res.errors, tot }, null, 1));
    expect(res.errors).toEqual([]);
  }, 300_000);
});
