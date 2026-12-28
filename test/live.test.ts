// Live history: a watched folder shows a new response within seconds, a quick read
// trusts a plain append, and the regular full read still heals anything the quick read could not see.
import { appendFileSync, closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HistoryDb, keyId } from "../src/main/history/db";
import { scan, type Source } from "../src/main/history/scan";
import { DROPPED_WALK_MS, HistoryService, WALK_MS } from "../src/main/history/service";
import type { HistoryStatus, RecordChange, UsageRecord } from "../src/shared/types";
import { fromWire, toWire, type Keyed } from "../src/shared/wire";
import { mergedRecords } from "./merged";

const line = (id: string, input: number, ts = "2026-10-21T09:00:00Z", output = 1) => JSON.stringify({
  type: "assistant", uuid: `u-${id}-${output}`, timestamp: ts, requestId: `r-${id}`, sessionId: "s1", cwd: "/home/u/proj",
  message: { model: "claude-opus-5-5", id, type: "message", role: "assistant", content: [], usage: { input_tokens: input, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: output } },
}) + "\n";

let dirs: string[] = [];
const svcs: HistoryService[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "toolstat-live-")); dirs.push(d); return d; };
afterEach(() => { for (const s of svcs.splice(0)) s.unwatch(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs = []; });
const src = (dir: string): Source[] => [{ tool: "claude", dir, match: (n) => n.endsWith(".jsonl") }];
const sum = (recs: UsageRecord[]) => recs.reduce((s, r) => s + r.input, 0);
const until = async (ok: () => boolean, ms: number) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 50)); return ok(); };

describe("quick reads", () => {
  it("pick up an appended response", async () => {
    const d = tmp(), f = join(d, "s.jsonl");
    writeFileSync(f, line("m1", 1));
    let res = await scan(src(d), new HistoryDb());
    appendFileSync(f, line("m2", 20));
    res = await scan(src(d), res.cache, undefined, { quick: true });
    expect(sum(mergedRecords(res.cache))).toBe(21);
  });

  it("trust the append; the next full read heals a rewrite far before the end", async () => {
    const d = tmp(), f = join(d, "s.jsonl");
    const filler = Array.from({ length: 60 }, (_, i) => JSON.stringify({ type: "user", i, pad: "x".repeat(100) })).join("\n") + "\n";
    writeFileSync(f, line("m1", 1) + filler);
    let res = await scan(src(d), new HistoryDb());
    writeFileSync(f, line("m1", 9) + filler + line("m2", 80));
    res = await scan(src(d), res.cache, undefined, { quick: true });
    expect(sum(mergedRecords(res.cache))).toBe(81); // the quick read saw only the append
    res = await scan(src(d), res.cache);
    expect(sum(mergedRecords(res.cache))).toBe(89);
  });
});

describe("watching", () => {
  const start = async () => {
    const root = tmp(), dir = join(root, "projects", "p");
    mkdirSync(dir, { recursive: true });
    const f = join(dir, "s.jsonl");
    writeFileSync(f, line("m1", 1));
    const page: Keyed = new Map(), updates: RecordChange[] = [];
    let recs: UsageRecord[] = [], reads = 0;
    const svc = new HistoryService(new HistoryDb(), () => src(join(root, "projects")), (u: RecordChange | null, st: HistoryStatus) => {
      if (u) { updates.push(u); recs = fromWire(structuredClone(toWire({ change: u })), page).records!; }
      if (st.scanning) reads++;
    });
    svcs.push(svc);
    await svc.rescan();
    svc.watch();
    await new Promise((r) => setTimeout(r, 300)); // the watcher is ready
    return { f, dir: join(root, "projects"), svc, page, recs: () => recs, reads: () => reads, changes: () => updates.slice(1) };
  };

  it("shows a new response within 3 seconds", async () => {
    const t = await start();
    appendFileSync(t.f, line("m2", 20));
    expect(await until(() => sum(t.recs()) === 21, 3000)).toBe(true);
  });

  it("ignores events that are not new bytes, such as a read of the file", async () => {
    const t = await start();
    const before = t.reads();
    readFileSync(t.f);
    await new Promise((r) => setTimeout(r, 2500));
    expect(t.reads()).toBe(before);
  });

  it("sends a live read's added, changed and removed responses, and the page ends as a fresh read", async () => {
    const t = await start();
    const next = async (n: number) => { expect(await until(() => t.changes().length === n, 4000)).toBe(true); return t.changes()[n - 1]; };
    const keys = (c: RecordChange) => ({ added: c.added.map(([k]) => k), changed: c.changed.map(([k, r]) => [k, r.output]), removed: c.removed });
    appendFileSync(t.f, line("m2", 20));
    expect(keys(await next(1))).toEqual({ added: [keyId("claude:m2:r-m2")], changed: [], removed: [] });
    appendFileSync(t.f, line("m2", 20, undefined, 9));
    expect(keys(await next(2)), "a later line of the same response carries its full output").toEqual({ added: [], changed: [[keyId("claude:m2:r-m2"), 9]], removed: [] });
    writeFileSync(t.f, line("m1", 1));
    expect(keys(await next(3))).toEqual({ added: [], changed: [], removed: [keyId("claude:m2:r-m2")] });
    expect(t.page).toEqual(t.svc.merged());
    expect(t.recs()).toEqual(mergedRecords((await scan(src(t.dir), new HistoryDb())).cache));
    await t.svc.rescan();
    expect(t.changes(), "a full read after the live reads has nothing to send").toHaveLength(3);
  }, 20_000);

  it("reads at most every 10 seconds while another window is in use, and at once when asked", async () => {
    const dir = join(tmp(), "projects"), f = join(dir, "s.jsonl");
    mkdirSync(dir);
    writeFileSync(f, line("m1", 1));
    let inUse = false;
    const svc = new HistoryService(new HistoryDb(), () => src(dir), () => {}, () => inUse), input = () => sum([...svc.merged().values()]);
    svcs.push(svc);
    await svc.start();
    await new Promise((r) => setTimeout(r, 300));
    appendFileSync(f, line("m2", 20));
    expect(await until(() => input() === 21, 4000), "the first response after a quiet spell shows at once").toBe(true);
    appendFileSync(f, line("m3", 300));
    expect(await until(() => input() === 321, 3500)).toBe(false);
    inUse = true;
    await svc.poll(); // the window takes focus
    expect(input()).toBe(321);
    appendFileSync(f, line("m4", 4000));
    expect(await until(() => input() === 4321, 4500), "the wait set before focus no longer applies").toBe(true);
  }, 20_000);

  it("stops when unwatched", async () => {
    const t = await start();
    t.svc.unwatch();
    appendFileSync(t.f, line("m2", 20));
    await new Promise((r) => setTimeout(r, 2500));
    expect(sum(t.recs())).toBe(1);
  });
});

describe("polling between walks", () => {
  const start = async () => {
    const dir = join(tmp(), "projects"), f = join(dir, "s.jsonl");
    mkdirSync(dir);
    writeFileSync(f, line("m1", 1));
    const svc = new HistoryService(new HistoryDb(), () => src(dir), () => {});
    svcs.push(svc);
    await svc.rescan();
    return { dir, f, svc, input: () => sum([...svc.merged().values()]) };
  };
  afterEach(() => { vi.restoreAllMocks(); });

  it("reads what a tool wrote while it keeps its file open, watched or not", async () => {
    const t = await start(), fd = openSync(t.f, "a");
    try {
      writeSync(fd, line("m2", 20));
      await t.svc.poll();
      expect(t.input()).toBe(21);
      expect(Object.values(t.svc.status.perFolder), "the folder's own count follows").toEqual([2]);
    } finally { closeSync(fd); }
  });

  it("finds a new file at the next walk, 30 minutes on, and at once in a folder that can't be watched", async () => {
    const t = await start();
    writeFileSync(join(t.dir, "new.jsonl"), line("m2", 20));
    await t.svc.poll();
    expect(t.input(), "no walk is due and no watcher runs").toBe(1);
    const at = performance.now(), day = Date.now() - 86_400_000;
    vi.spyOn(performance, "now").mockImplementation(() => at + WALK_MS);
    vi.spyOn(Date, "now").mockImplementation(() => day); // a clock set back stops nothing
    await t.svc.poll();
    expect(t.input()).toBe(21);
    vi.restoreAllMocks();

    const later = join(tmp(), "later");
    const svc = new HistoryService(new HistoryDb(), () => src(later), () => {});
    svcs.push(svc);
    await svc.rescan();
    svc.watch(); // the folder does not exist yet
    mkdirSync(later);
    writeFileSync(join(later, "s.jsonl"), line("m3", 300));
    await svc.poll();
    expect(sum([...svc.merged().values()])).toBe(300);
  });

  it("a watcher event without a file name brings the walk within 10 minutes, however many more come", async () => {
    const t = await start();
    t.svc.watch();
    await new Promise((r) => setTimeout(r, 300));
    const [w] = (t.svc as unknown as { watchers: import("node:fs").FSWatcher[] }).watchers;
    t.svc.unwatch();
    writeFileSync(join(t.dir, "new.jsonl"), line("m2", 20));
    const at = performance.now();
    w.emit("change", "rename", null);
    await t.svc.poll();
    expect(t.input(), "this app's own walk drops events, so an immediate walk would repeat itself").toBe(1);
    vi.spyOn(performance, "now").mockImplementation(() => at + DROPPED_WALK_MS + 5000);
    w.emit("change", "rename", null);
    await t.svc.poll();
    expect(t.input()).toBe(21);
  });
});

describe("the first read", () => {
  it("keeps the saved count and first day in step with replies when closed during a read", async () => {
    const root = tmp(), dir = join(root, "projects"), path = join(root, "h.db");
    mkdirSync(dir);
    for (let i = 0; i < 12; i++) writeFileSync(join(dir, i + ".jsonl"), line("m" + i, 1));
    let closed = false;
    const svc = new HistoryService(new HistoryDb(path), () => src(dir), (_change, status) => {
      if (!closed && status.filesDone === 10) { closed = true; svc.close(); }
    });
    await svc.rescan();
    expect(closed).toBe(true);
    const next = new HistoryService(new HistoryDb(path), () => src(dir), () => {});
    try {
      await next.rescan();
      expect(next.merged().size).toBe(12);
      expect(next.count).toBe(12);
      expect(next.status.earliest.claude).toBe(Date.parse("2026-10-21T09:00:00Z"));
    } finally { next.close(); }
  });

  it("a file made while it runs shows within seconds", async () => {
    const dir = join(tmp(), "projects");
    mkdirSync(dir);
    writeFileSync(join(dir, "a.jsonl"), line("m1", 1));
    let made = false;
    const svc = new HistoryService(new HistoryDb(), () => src(dir), (_u, st) => {
      if (st.filesDone && !made) { made = true; writeFileSync(join(dir, "b.jsonl"), line("m2", 20)); } // the folder is listed by now
    });
    svcs.push(svc);
    await svc.start();
    await vi.waitFor(() => expect(sum([...svc.merged().values()])).toBe(21), 10_000);
  }, 15_000);

  it("without a readable folder choice, nothing kept is dropped", async () => {
    const dir = join(tmp(), "projects");
    mkdirSync(dir);
    writeFileSync(join(dir, "a.jsonl"), line("m1", 1));
    const db = new HistoryDb();
    await new HistoryService(db, () => src(dir), () => {}).rescan();
    const count = async (sources: () => ReturnType<typeof src> | null) => { const svc = new HistoryService(db, sources, () => {}); svcs.push(svc); await svc.rescan(); return db.count; };
    expect([await count(() => null), await count(() => [])]).toEqual([1, 0]);
  });
});

describe("a start from the saved history", () => {
  it.each(["save", "put"] as const)("reconciles the page when a failed %s rolls back additions, removals and edits", async (step) => {
    const dir = tmp(), f = join(dir, "s.jsonl"), db = new HistoryDb(), page: Keyed = new Map();
    const svc = new HistoryService(db, () => src(dir), (change) => {
      if (change) fromWire(structuredClone(toWire({ change })), page);
    });
    const saved = line("a", 1) + line("b", 2);
    writeFileSync(f, saved);
    await svc.rescan();
    writeFileSync(f, line("b", 20) + line("c", 30));
    await svc.rescan();
    expect(sum([...page.values()])).toBe(50);
    vi.spyOn(db, step).mockImplementationOnce(() => { throw new Error("disk full"); });
    if (step === "save") {
      svc.flush();
      expect(svc.lastRead.saveError).toBe("disk full");
    } else {
      appendFileSync(f, line("d", 40));
      await svc.rescan();
      expect(svc.lastRead.errors).toEqual(["disk full"]);
    }
    expect(page).toEqual(db.merged());
    writeFileSync(f, saved);
    await svc.rescan();
    expect(page).toEqual(db.merged());
    expect(sum([...page.values()])).toBe(3);
    svc.close();
  });

  const restart = async () => {
    const root = tmp(), dir = join(root, "projects"), f = join(dir, "s.jsonl");
    mkdirSync(dir, { recursive: true });
    writeFileSync(f, line("m1", 1) + line("m2", 20));
    const store = new HistoryDb();
    const first = new HistoryService(store, () => src(dir), () => {});
    await first.rescan();
    const updates: RecordChange[] = [], statuses: HistoryStatus[] = [];
    const svc = new HistoryService(store, () => src(dir), (u, st) => { if (u) updates.push(u); statuses.push(st); });
    return { f, svc, updates, statuses };
  };

  it("sends no history when its first read finds nothing new, and the status still says the read is complete", async () => {
    const t = await restart();
    await t.svc.rescan();
    expect(t.updates).toEqual([]);
    expect(t.statuses.at(-1)).toMatchObject({ scanning: false, complete: true });
    expect(sum([...t.svc.merged().values()])).toBe(21);
  });

  it("sends only what was written while the app was closed, and the page ends with all of it", async () => {
    const t = await restart(), page: Keyed = new Map();
    fromWire(toWire({ keyed: t.svc.merged() }), page);
    appendFileSync(t.f, line("m3", 300));
    await t.svc.rescan();
    expect(t.updates.map((u) => u.added.length)).toEqual([1]);
    for (const u of t.updates) fromWire(structuredClone(toWire({ change: u })), page);
    expect(sum([...page.values()])).toBe(321);
  });
});
