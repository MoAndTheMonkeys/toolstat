import { mkdirSync, mkdtempSync, promises as fsp, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { HistoryDb } from "../src/main/history/db";
import { listFiles, scan, type Source } from "../src/main/history/scan";

let dirs: string[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs = []; });

const tree = () => {
  const root = mkdtempSync(join(tmpdir(), "toolstat-list-")); dirs.push(root);
  for (let i = 0; i < 12; i++) {
    mkdirSync(join(root, `p${i}`, "sess", "subagents"), { recursive: true });
    writeFileSync(join(root, `p${i}`, `s${i}.jsonl`), "{}\n");
    writeFileSync(join(root, `p${i}`, "notes.txt"), "x");
    writeFileSync(join(root, `p${i}`, "sess", "subagents", `agent-${i}.jsonl`), "{}\n");
  }
  writeFileSync(join(root, "top.jsonl"), "{}\n");
  return root;
};
const source = (dir: string): Source => ({ tool: "claude", dir, match: (n) => n.endsWith(".jsonl") });

it("lists every matching file in the order of a depth-first walk in directory order", async () => {
  const root = tree();
  const serial = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? serial(p) : e.name.endsWith(".jsonl") ? [p] : [];
  });
  const listed = await listFiles(source(root));
  expect(listed.map((f) => f.path)).toEqual(serial(root));
  expect(listed.map((f) => f.path)).toHaveLength(25);
  const first = statSync(listed[0].path);
  expect(listed[0]).toMatchObject({ size: first.size, mtimeMs: first.mtimeMs, ino: first.ino });
});

it("reports a denied folder without its path and keeps the last successful read", async () => {
  const root = tree(), db = new HistoryDb(), path = join(root, "top.jsonl");
  writeFileSync(path, '{"type":"assistant","timestamp":"2026-12-26T10:00:00Z","message":{"id":"m","usage":{"input_tokens":3,"output_tokens":1}}}\n');
  await scan([source(root)], db);
  vi.spyOn(fsp, "readdir").mockRejectedValueOnce(Object.assign(new Error("private " + root), { code: "EACCES" }));
  const failed = await scan([source(root)], db);
  expect(failed.errors).toEqual(["Claude Code folder: permission denied"]);
  expect(db.files[path].gone).toBeUndefined();
  expect(db.merged().size).toBe(1);
  expect((await scan([source(root)], db)).errors).toEqual([]);
  db.close();
});

it("reports a database that cannot be checked, and stays quiet for a missing one", async () => {
  const root = tree(), db = new HistoryDb();
  const source: Source = { tool: "hermes", dir: root, db: "state.db", match: () => true };
  vi.spyOn(fsp, "stat").mockRejectedValueOnce(Object.assign(new Error("private " + root), { code: "EPERM" }));
  expect((await scan([source], db)).errors).toEqual(["Hermes Agent database: permission denied"]);
  expect((await scan([source], db)).errors).toEqual([]);
  db.close();
});

it("keeps several folder reads in flight at once, and no more than a few dozen", async () => {
  const root = tree();
  let now = 0, most = 0;
  const readdir = fsp.readdir.bind(fsp);
  vi.spyOn(fsp, "readdir").mockImplementation((async (...args: Parameters<typeof fsp.readdir>) => {
    most = Math.max(most, ++now);
    await new Promise((r) => setTimeout(r, 5));
    try { return await readdir(...args); } finally { now--; }
  }) as typeof fsp.readdir);
  await listFiles(source(root));
  expect(most).toBeGreaterThan(1);
  expect(most).toBeLessThanOrEqual(64);
});
