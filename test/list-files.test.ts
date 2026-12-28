import { mkdirSync, mkdtempSync, promises as fsp, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { listFiles, type Source } from "../src/main/history/scan";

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
