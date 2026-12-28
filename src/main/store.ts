// Small JSON files in the app's own data folder. Writes go through a temp file, flushed to the disk, and rename, so
// neither a crash nor a power cut leaves a half-written file; a damaged file falls back to its second copy, else to
// defaults, rather than blocking startup.
import { promises as fsp, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Log } from "./log";

// Windows refuses the rename while another program holds the target open; it usually lets go within a few hundred ms.
const RENAME_RETRIES = 5, RENAME_DELAY_MS = 100;
const RETRY_FIRST_MS = 250, RETRY_MAX_MS = 4000, FLUSH_DELAY_MS = 100;
// Failures of one file less than this far apart, with the same code, are one burst: one failure line and one recovery line.
const BURST_MS = 60_000;
/** What the person made and nothing else can bring back. Each is kept twice, one written after the other. */
const TWICE: ReadonlySet<string> = new Set(["settings.json", "dashboards.json"]);
const copyOf = (name: string) => `${name}.copy`;
const blocked = (e: unknown) => ["EPERM", "EBUSY"].includes((e as NodeJS.ErrnoException).code ?? "");
export const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; } };

async function put(p: string, text: string): Promise<void> {
  const tmp = `${p}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, text, { flush: true });
  await replace(tmp, p);
}

async function replace(tmp: string, p: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try { return await fsp.rename(tmp, p); }
    catch (e) {
      if (!blocked(e) || attempt === RENAME_RETRIES) { await fsp.rm(tmp, { force: true }).catch(() => {}); throw e; }
      await sleep(RENAME_DELAY_MS);
    }
  }
}

type Write = { seq: number; value: unknown; landed?: () => void };

export class JsonStore {
  /** `folders` are the subfolders it writes into, cleaned like the data folder itself. */
  constructor(private readonly dir: string, private readonly log?: Pick<Log, "write">, folders: string[] = []) {
    // A killed run leaves its temp files behind. A second launch that loses the single-instance lock opens the
    // same folder too, so a temp file of a running process stays.
    for (const d of [dir, ...folders.map((f) => join(dir, f))]) {
      try {
        for (const f of readdirSync(d)) {
          const pid = Number(/\.json(?:\.copy)?\.(\d+)\.tmp$/.exec(f)?.[1]);
          if (pid && pid !== process.pid && !alive(pid)) rmSync(join(d, f), { force: true });
        }
      } catch { /* no folder yet */ }
    }
  }

  path(name: string): string {
    return join(this.dir, name);
  }

  read<T>(name: string, fallback: T, validate?: (v: unknown) => v is T): T {
    const from = (file: string): T => {
      const v = JSON.parse(readFileSync(this.path(file), "utf8"));
      if (validate && !validate(v)) throw new Error("not what Toolstat wrote");
      return v as T;
    };
    try { return from(name); }
    catch (e) {
      if (!TWICE.has(name) || (e as NodeJS.ErrnoException).code === "ENOENT") return fallback;
      try {
        const v = from(copyOf(name));
        this.log?.write("error", "store-second-copy", { file: name });
        return v;
      } catch { return fallback; }
    }
  }

  private queue = new Map<string, Promise<void>>();
  private seq = 0;
  /** The newest kept value per file that has not reached disk yet. */
  private pending = new Map<string, Write>();
  private retry = new Map<string, { timer: NodeJS.Timeout | null; delay: number }>();
  private trouble = new Map<string, { at: number; code?: string; recovered: boolean }>();

  /**
   * Serialized per file, so a slow write is never overtaken by an older one. Rejects when the write fails.
   * With `retry`, a failed value is also kept and written again in the background until it or a newer write lands.
   * `landed` runs once this value reaches disk, whether now or on a background retry.
   */
  write(name: string, value: unknown, { retry = false, landed }: { retry?: boolean; landed?: () => void } = {}): Promise<void> {
    const w = { seq: ++this.seq, value, landed };
    return this.run(name, () => w, retry);
  }

  /** Writes every kept value now and keeps trying until all land, for at most `ms`. */
  async flush(ms: number): Promise<void> {
    const deadline = Date.now() + ms, left = () => deadline - Date.now();
    const settle = () => Promise.race([Promise.all(this.queue.values()), sleep(Math.max(0, left()), undefined, { ref: false })]);
    await settle();
    while (this.pending.size && left() > 0) {
      for (const name of this.pending.keys()) {
        const r = this.retry.get(name);
        if (r?.timer) { clearTimeout(r.timer); r.timer = null; }
        void this.run(name, () => this.pending.get(name), true).catch(() => {});
      }
      await settle();
      if (this.pending.size && left() > 0) await sleep(Math.min(FLUSH_DELAY_MS, left()));
    }
  }

  private run(name: string, next: () => Write | undefined, keep: boolean): Promise<void> {
    const prev = this.queue.get(name) ?? Promise.resolve();
    const done = prev.then(async () => {
      // Read when the turn comes, so a background retry always writes the newest kept value.
      const w = next();
      if (!w) return;
      try {
        const p = this.path(name);
        await fsp.mkdir(dirname(p), { recursive: true });
        const text = JSON.stringify(w.value);
        await put(p, text);
        if (TWICE.has(name)) await put(this.path(copyOf(name)), text).catch(() => { /* the file itself is on disk */ });
      } catch (e) {
        this.failed(name, e, keep ? w : undefined);
        throw e;
      }
      w.landed?.();
      this.landed(name, w.seq);
    });
    // The queue continues after a failure; the caller still sees it.
    this.queue.set(name, done.catch(() => {}));
    return done;
  }

  private landed(name: string, seq: number) {
    const t = this.trouble.get(name);
    if (t && !t.recovered) { t.recovered = true; this.log?.write("info", "store-write-recovered", { file: name }); }
    if ((this.pending.get(name)?.seq ?? Infinity) > seq) return;
    this.pending.delete(name);
    const r = this.retry.get(name);
    if (r?.timer) clearTimeout(r.timer);
    this.retry.delete(name);
  }

  private failed(name: string, e: unknown, kept?: Write) {
    const now = Date.now(), code = (e as NodeJS.ErrnoException).code, t = this.trouble.get(name);
    if (t && now - t.at < BURST_MS && t.code === code) t.at = now;
    else {
      this.trouble.set(name, { at: now, code, recovered: false });
      this.log?.write("error", "store-write-failed", { file: name, code });
    }
    if (kept && (this.pending.get(name)?.seq ?? 0) < kept.seq) this.pending.set(name, kept);
    if (!this.pending.has(name)) return;
    const r = this.retry.get(name) ?? { timer: null, delay: RETRY_FIRST_MS };
    this.retry.set(name, r);
    if (r.timer) return;
    r.timer = setTimeout(() => {
      r.timer = null;
      r.delay = Math.min(r.delay * 2, RETRY_MAX_MS);
      void this.run(name, () => this.pending.get(name), true).catch(() => {});
    }, r.delay);
    r.timer.unref();
  }
}
