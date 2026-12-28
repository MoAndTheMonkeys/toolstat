// Each allowed folder shows how many responses the last read found in it, so a folder that adds nothing is visible.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { HistoryService, sourcesFor } from "../src/main/history/service";
import { HistoryDb } from "../src/main/history/db";
import type { DataFolder, HistoryStatus } from "../src/shared/types";

const root = mkdtempSync(join(tmpdir(), "toolstat-perfolder-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const line = (id: string) => JSON.stringify({ type: "assistant", timestamp: "2026-10-25T10:00:00Z", requestId: `r-${id}`, cwd: "F:\\app", message: { id, model: "claude-opus-5-5", usage: { input_tokens: 1, output_tokens: 2 } } });

it("counts distinct responses per folder and tool, however the folder is spelled, a copy once in each folder, an empty folder as zero", async () => {
  const a = join(root, ".claude", "projects"), b = join(root, ".claude-second", "projects"), empty = join(root, "Downloads");
  mkdirSync(join(a, "p"), { recursive: true });
  mkdirSync(join(b, "p"), { recursive: true });
  mkdirSync(empty, { recursive: true });
  writeFileSync(join(a, "p", "s.jsonl"), [line("m1"), line("m2"), line("m2")].join("\n") + "\n");
  writeFileSync(join(b, "p", "s.jsonl"), [line("m2"), line("m3"), line("m4")].join("\n") + "\n");
  // b spelled with forward slashes, and the same folder also allowed for Codex, which finds nothing there.
  const bSlashes = b.replace(/\\/g, "/");
  const folders: DataFolder[] = [{ path: a, kind: "claude", enabled: true }, { path: bSlashes, kind: "claude", enabled: true }, { path: bSlashes, kind: "codex", enabled: true }, { path: empty, kind: "claude", enabled: true }];
  let status: HistoryStatus | null = null;
  const svc = new HistoryService(new HistoryDb(), () => sourcesFor(folders), (_u, st) => { status = st; });
  await svc.rescan();
  expect(status!.perFolder).toEqual({ [`claude|${a}`]: 2, [`claude|${bSlashes}`]: 3, [`codex|${bSlashes}`]: 0, [`claude|${empty}`]: 0 });
  expect(svc.count).toBe(4);
});
