import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HistoryService } from "../src/main/history/service";
import { HistoryDb } from "../src/main/history/db";
import { emptyScope } from "../src/shared/dashboards";
import { select, totals } from "../src/shared/dashdata";
import { rescanMessage } from "../src/shared/refresh";
import type { HistoryStatus, UsageRecord } from "../src/shared/types";

const line = (id: string, ts: string, out: number) =>
  JSON.stringify({ type: "assistant", timestamp: ts, requestId: `r-${id}`, cwd: "/w/p", message: { id, model: "m", usage: { input_tokens: 1, output_tokens: out } } }) + "\n";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe("manual history refresh", () => {
  it("says only what the read itself found, response by response", () => {
    const c = (added: number, changed: number, removed: number) => ({ added, changed, removed });
    expect(rescanMessage(c(1, 0, 0), [])).toBe("History read: 1 new response.");
    expect(rescanMessage(c(1240, 2, 1), [])).toBe("History read: 1,240 new responses, 2 responses changed, 1 response removed.");
    expect(rescanMessage(c(0, 1, 0), [])).toBe("History read: 1 response changed.");
    expect(rescanMessage(c(0, 0, 0), [])).toBe("History is up to date: no new, changed or removed responses since the last read.");
    expect(rescanMessage(c(0, 0, 0), ["a.jsonl: EACCES"])).toBe("Some history files couldn't be read: a.jsonl: EACCES. Their earlier records are kept.");
    expect(rescanMessage(c(2, 0, 0), ["a.jsonl: EACCES", "b.jsonl: EIO"])).toBe("History partly read: 2 new responses. Some history files couldn't be read: a.jsonl: EACCES (and 1 more). Their earlier records are kept.");
  });

  it("a response read after the page's clock is inside the range once the clock reaches the read", () => {
    // The page's clock moves every 30 seconds. A response written between two ticks is in the footer's count at once,
    // so the tiles must not leave it out until the next tick.
    const clockAtTick = Date.parse("2026-10-19T09:00:30Z");
    const readAt = Date.parse("2026-10-19T09:00:52Z");
    const rec: UsageRecord = { ts: Date.parse("2026-10-19T09:00:49Z"), tool: "claude", model: "m", project: "/w/p", input: 1, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: 9 };
    const tokens = (now: number) => totals(select([rec], emptyScope(), "30d", now).cur, () => null).tokens;
    expect(tokens(clockAtTick)).toBe(0);
    expect(tokens(readAt)).toBe(10);
  });

  it("a refresh requested during a read resolves only after a later read that sees newer files", async () => {
    const home = mkdtempSync(join(tmpdir(), "toolstat-refresh-")); dirs.push(home);
    const projects = join(home, "projects"), p = join(projects, "x");
    mkdirSync(p, { recursive: true });
    for (let i = 0; i < 3; i++) writeFileSync(join(p, `a${i}.jsonl`), line(`m${i}`, "2026-10-19T10:00:00Z", 5));
    let second: Promise<void> | null = null;
    const svc: HistoryService = new HistoryService(new HistoryDb(), () => [{ tool: "claude", dir: projects, match: (n) => n.endsWith(".jsonl") }], (_r, st: HistoryStatus) => {
      // After the first read has listed and read its files, a new file appears and the user asks again.
      if (!second && st.scanning && st.filesDone >= 3) {
        writeFileSync(join(p, "new.jsonl"), line("m-new", "2026-10-19T10:05:00Z", 7));
        second = svc.rescan();
      }
    });
    mkdirSync(join(home, "profile"), { recursive: true });
    const first = svc.rescan();
    await first;
    expect(second).not.toBeNull();
    expect(svc.count).toBe(3); // the first read listed its files before the new one was written
    await second;
    expect(svc.count).toBe(4); // the request made meanwhile waited for the read that includes it
    expect(svc.lastRead.change).toEqual({ added: 1, changed: 0, removed: 0 });
  });

  it("each read reports new, changed in place, removed and unreadable files against the read before", async () => {
    const home = mkdtempSync(join(tmpdir(), "toolstat-refresh-")); dirs.push(home);
    const projects = join(home, "projects"), p = join(projects, "x");
    mkdirSync(p, { recursive: true }); mkdirSync(join(home, "profile"));
    writeFileSync(join(p, "a.jsonl"), line("m1", "2026-10-19T10:00:00Z", 5) + line("m2", "2026-10-19T10:01:00Z", 6));
    writeFileSync(join(p, "b.jsonl"), line("m3", "2026-10-19T10:02:00Z", 7));
    const svc = new HistoryService(new HistoryDb(), () => [{ tool: "claude", dir: projects, match: (n) => n.endsWith(".jsonl") }], () => {});
    await svc.rescan();
    expect(svc.lastRead.change).toEqual({ added: 3, changed: 0, removed: 0 });
    await svc.rescan();
    expect(svc.lastRead).toEqual({ change: { added: 0, changed: 0, removed: 0 }, errors: [] }); // unchanged files
    // In place: m2's output rewritten (same response id, so the same count of responses) and a new one.
    writeFileSync(join(p, "a.jsonl"), line("m1", "2026-10-19T10:00:00Z", 5) + line("m2", "2026-10-19T10:01:00Z", 60) + line("m4", "2026-10-19T10:03:00Z", 8));
    await svc.rescan();
    expect(svc.lastRead.change).toEqual({ added: 1, changed: 1, removed: 0 });
    expect(svc.count).toBe(4);
    // A replaced response: same count, one gone and one new. A net count alone would say "no change".
    writeFileSync(join(p, "b.jsonl"), line("m5", "2026-10-19T10:04:00Z", 9));
    await svc.rescan();
    expect(svc.lastRead.change).toEqual({ added: 1, changed: 0, removed: 1 });
    expect(svc.count).toBe(4);
    // A deleted file's usage is kept as last read.
    rmSync(join(p, "b.jsonl"));
    await svc.rescan();
    expect(svc.lastRead.change).toEqual({ added: 0, changed: 0, removed: 0 });
    expect(svc.count).toBe(4);
    // A file that grows but can't be read: the read reports it, and the records read before are kept.
    writeFileSync(join(p, "c.jsonl"), line("m6", "2026-10-19T10:05:00Z", 4));
    await svc.rescan();
    writeFileSync(join(p, "c.jsonl"), line("m6", "2026-10-19T10:05:00Z", 4) + line("m7", "2026-10-19T10:06:00Z", 4));
    // Windows ignores POSIX permission bits, so an unreadable file can only be made this way elsewhere.
    if (process.platform !== "win32") {
      chmodSync(join(p, "c.jsonl"), 0o000);
      try {
        await svc.rescan();
        expect(svc.lastRead.errors).toHaveLength(1);
        expect(svc.lastRead.change).toEqual({ added: 0, changed: 0, removed: 0 });
        expect(Array.from(svc.merged().values(), (r) => r.output)).toContain(4); // m6 kept
      } finally { chmodSync(join(p, "c.jsonl"), 0o644); }
    }
  });

  it("saves on the first read, then only after a gap or on quit", async () => {
    const home = mkdtempSync(join(tmpdir(), "toolstat-refresh-")); dirs.push(home);
    const projects = join(home, "projects"), p = join(projects, "x");
    mkdirSync(p, { recursive: true });
    writeFileSync(join(p, "a.jsonl"), line("m1", "2026-10-19T10:00:00Z", 5));
    const db = new HistoryDb(join(home, "h.db"));
    const saved = () => { const d = new DatabaseSync(join(home, "h.db"), { readOnly: true }); try { return d.prepare("select count(*) n from rec").get()!.n; } finally { d.close(); } };
    const svc = new HistoryService(db, () => [{ tool: "claude", dir: projects, match: (n) => n.endsWith(".jsonl") }], () => {});
    await svc.rescan();
    writeFileSync(join(p, "a.jsonl"), line("m1", "2026-10-19T10:00:00Z", 5) + line("m2", "2026-10-19T10:01:00Z", 5));
    await svc.rescan();
    expect([svc.count, saved()]).toEqual([2, 1]);
    svc.flush();
    expect(saved()).toBe(2);
    writeFileSync(join(p, "a.jsonl"), line("m1", "2026-10-19T10:00:00Z", 5) + line("m2", "2026-10-19T10:01:00Z", 5) + line("m3", "2026-10-19T10:02:00Z", 5));
    const at = performance.now(), day = Date.now() - 86_400_000;
    const clocks = [vi.spyOn(performance, "now").mockImplementation(() => at + 60_000), vi.spyOn(Date, "now").mockImplementation(() => day)];
    try { await svc.rescan(); } finally { for (const c of clocks) c.mockRestore(); }
    expect(saved(), "a minute on, whatever the wall clock says").toBe(3);
    svc.close();
  });

  it("a slow first read reports every response it found, not only those since its last progress update", async () => {
    const home = mkdtempSync(join(tmpdir(), "toolstat-refresh-")); dirs.push(home);
    const projects = join(home, "projects"), p = join(projects, "x");
    mkdirSync(p, { recursive: true }); mkdirSync(join(home, "profile"));
    for (let i = 0; i < 3; i++) writeFileSync(join(p, `a${i}.jsonl`), line(`m${i}`, "2026-10-19T10:00:00Z", 5));
    const svc = new HistoryService(new HistoryDb(), () => [{ tool: "claude", dir: projects, match: (n) => n.endsWith(".jsonl") }], () => {});
    let t = performance.now();
    const clock = vi.spyOn(performance, "now").mockImplementation(() => (t += 2000)); // every progress update shows what was read so far
    try { await svc.rescan(); } finally { clock.mockRestore(); }
    expect(svc.lastRead.change).toEqual({ added: 3, changed: 0, removed: 0 });
  });

  it("a folder change during a read makes the next read a first read again", async () => {
    const home = mkdtempSync(join(tmpdir(), "toolstat-refresh-")); dirs.push(home);
    const projects = join(home, "projects"), other = join(home, "other"), p = join(projects, "x");
    mkdirSync(p, { recursive: true }); mkdirSync(join(other, "y"), { recursive: true }); mkdirSync(join(home, "profile"));
    for (let i = 0; i < 3; i++) writeFileSync(join(p, `a${i}.jsonl`), line(`m${i}`, "2026-10-19T10:00:00Z", 5));
    writeFileSync(join(other, "y", "b.jsonl"), line("m-other", "2026-10-19T10:05:00Z", 7));
    const folders = [projects];
    let restarted: Promise<void> | null = null, reads = 0, asked = false;
    const after: HistoryStatus[] = [];
    const svc: HistoryService = new HistoryService(new HistoryDb(), () => folders.map((dir) => ({ tool: "claude", dir, match: (n: string) => n.endsWith(".jsonl") })), (_u, status) => {
      if (restarted) after.push(status);
      // While the second read is under way, the person adds a folder.
      if (reads === 2 && status.scanning && !asked) { asked = true; void Promise.resolve().then(() => { folders.push(other); restarted = svc.restart(); }); }
    });
    reads = 1; await svc.rescan();
    reads = 2; await svc.rescan();
    await restarted;
    expect(svc.count).toBe(4);
    expect(after.filter((s) => !s.scanning).map((s) => s.complete)).toEqual([false, true]); // the interrupted read does not end the first read
  });

  it("a failed cache save keeps the read's change and is not reported as unreadable history", async () => {
    const home = mkdtempSync(join(tmpdir(), "toolstat-refresh-")); dirs.push(home);
    const projects = join(home, "projects"), p = join(projects, "x");
    mkdirSync(p, { recursive: true }); mkdirSync(join(home, "profile"));
    writeFileSync(join(p, "a.jsonl"), line("m1", "2026-10-19T10:00:00Z", 5));
    const db = new HistoryDb(), save = vi.spyOn(db, "save").mockImplementation(() => { throw new Error("ENOSPC: no space left on device"); });
    const svc = new HistoryService(db, () => [{ tool: "claude", dir: projects, match: (n) => n.endsWith(".jsonl") }], () => {});
    await svc.rescan();
    expect(svc.lastRead).toEqual({ change: { added: 1, changed: 0, removed: 0 }, errors: [], saveError: "ENOSPC: no space left on device" });
    expect(rescanMessage(svc.lastRead.change, svc.lastRead.errors, svc.lastRead.saveError)).toBe(
      "History read: 1 new response. Couldn't save the history cache on this computer (ENOSPC: no space left on device); the next start reads these files again.");
    // What was not saved is read again, and saved once the disk has room.
    save.mockRestore();
    await svc.rescan();
    expect([svc.count, svc.lastRead.saveError]).toEqual([1, undefined]);
  });
});
