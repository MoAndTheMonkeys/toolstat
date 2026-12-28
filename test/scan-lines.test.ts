import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HistoryDb } from "../src/main/history/db";
import { running, scan, type Source } from "../src/main/history/scan";
import { HistoryService } from "../src/main/history/service";
import { mergedRecords } from "./merged";

const line = (id: string, out: number, text = "") => JSON.stringify({
  type: "assistant", uuid: `u-${id}`, timestamp: "2026-10-24T09:00:00Z", requestId: `r-${id}`, sessionId: "s1", cwd: "/home/u/proj",
  message: { model: "claude-opus-5-5", id, type: "message", role: "assistant", content: [{ type: "text", text }], usage: { input_tokens: 3, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: out } },
}) + "\n";
const broken = '{"type":"assistant","message":{"usage":{"input_tok\n';

let dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "toolstat-lines-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs = []; });
const src = (dir: string): Source[] => [{ tool: "claude", dir, match: (n) => n.endsWith(".jsonl") }];

it("reads the first reply after a UTF-8 BOM and resumes across a split character and CRLF", async () => {
  const d = tmp(), f = join(d, "s.jsonl"), db = new HistoryDb();
  const bytes = Buffer.from("\uFEFF" + line("one", 4).replace("proj", "📚").replace("\n", "\r\n"));
  const cut = bytes.indexOf("📚") + 2;
  writeFileSync(f, bytes.subarray(0, cut));
  await scan(src(d), db);
  expect(db.files[f].offset).toBe(0);
  writeFileSync(f, bytes.subarray(cut), { flag: "a" });
  await scan(src(d), db);
  expect(mergedRecords(db)).toMatchObject([{ project: "/home/u/📚", output: 4 }]);
  expect(db.files[f]).toMatchObject({ offset: bytes.length, skipped: 0 });
  db.close();
});

describe("long lines", () => {
  it("a 20 MB single line reads as one record", async () => {
    const d = tmp();
    writeFileSync(join(d, "s.jsonl"), line("m0", 1) + line("m1", 7, "x".repeat(20 * 2 ** 20)) + line("m2", 2));
    const res = await scan(src(d), new HistoryDb());
    expect(mergedRecords(res.cache).map((r) => r.output)).toEqual([1, 7, 2]);
    expect(res.errors).toEqual([]);
  });

  it("a line too long to decode fails its own file and the read carries on", async () => {
    const d = tmp(), big = join(d, "big.jsonl");
    writeFileSync(big, line("m1", 7, "x".repeat(3 * 2 ** 20)));
    writeFileSync(join(d, "small.jsonl"), line("m2", 2));
    const concat = vi.spyOn(Buffer, "concat").mockImplementation(() => { throw new RangeError("Invalid string length"); });
    try {
      const res = await scan(src(d), new HistoryDb());
      expect(res.errors).toEqual(["Claude Code big.jsonl: a line too long to read"]);
      expect(mergedRecords(res.cache).map((r) => r.output)).toEqual([2]);
    } finally { concat.mockRestore(); }
  }, 10_000);
});

describe("skipped lines", () => {
  it("a reread file keeps the skipped count", async () => {
    const root = tmp(), dir = join(root, "projects"), f = join(dir, "s.jsonl");
    mkdirSync(dir);
    writeFileSync(f, line("m1", 1) + broken);
    const store = new HistoryDb(join(root, "h.db"));
    const svc = new HistoryService(store, () => src(dir), () => {});
    await svc.rescan();
    expect(svc.status.skippedLines).toBe(1);
    writeFileSync(f, line("m1", 12) + broken);
    await svc.rescan();
    expect(svc.status.skippedLines).toBe(1);
    svc.close();
    const again = new HistoryService(new HistoryDb(join(root, "h.db")), () => src(dir), () => {});
    expect(again.status.skippedLines).toBe(1);
    await again.rescan();
    expect(again.status.skippedLines).toBe(1);
    rmSync(f);
    await again.rescan();
    expect(again.status.skippedLines).toBe(1); // a deleted file's usage is kept as last read
    again.close();
  });
});

describe("deleted files", () => {
  it("a deleted file leaves running and keeps its usage", async () => {
    const d = tmp(), f = join(d, "s.jsonl");
    writeFileSync(f, line("m1", 1));
    let res = await scan(src(d), new HistoryDb());
    expect(running.has(f)).toBe(true);
    rmSync(f);
    res = await scan(src(d), res.cache);
    expect(res.cache.files[f]).toMatchObject({ gone: true });
    expect(running.has(f)).toBe(false);
  });
});
