// The hub's management key on disk, encrypted with the OS keyring through Electron's safeStorage. Refuses to store a
// key when encryption is unavailable or Linux would use its unprotected "basic_text" fallback.
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import type { JsonStore } from "../store";

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  getSelectedStorageBackend?(): string;
  encryptString(plain: string): Buffer;
  decryptString(enc: Buffer): string;
  decryptStringAsync(enc: Buffer): Promise<{ result: string }>;
}

export const HUB_KEY_FILE = "hub-key.json";
interface Stored { enc: string; last4: string; savedAt: number }

export function protectionOf(ss: SafeStorageLike, platform = process.platform): { ok: true } | { ok: false; reason: string } {
  if (!ss.isEncryptionAvailable()) return { ok: false, reason: "This computer's keyring isn't available, so Toolstat won't store a key." };
  const backend = platform === "linux" ? ss.getSelectedStorageBackend?.() ?? "unknown" : "os";
  if (backend === "basic_text" || backend === "unknown") return { ok: false, reason: "No system keyring is in use (only unprotected storage), so Toolstat won't store a key." };
  return { ok: true };
}

/** The management key in hub-key.json under its hub's address, so it is only ever sent to that hub. */
export class KeyStore {
  constructor(private readonly store: JsonStore, private readonly ss: SafeStorageLike, private readonly platform = process.platform) {}

  private read(): Partial<Record<string, Stored>> {
    const disk = this.store.read<Partial<Record<string, Stored>>>(HUB_KEY_FILE, {}, (v): v is Partial<Record<string, Stored>> => !!v && typeof v === "object" && !Array.isArray(v));
    for (const [url, s] of Object.entries(disk)) if (typeof s?.enc !== "string" || typeof s.last4 !== "string" || s.last4.length !== 4) delete disk[url];
    return disk;
  }

  list(): { url: string; last4: string }[] {
    return Object.entries(this.read()).map(([url, s]) => ({ url, last4: s!.last4 }));
  }

  has(url: string): boolean { return !!this.read()[url]; }

  /**
   * The key for main-process use only. null when absent or it can't be decrypted. After an update macOS can ask for the
   * person's password first, and `decryptString` would hold the whole app until then, its window still empty. Elsewhere
   * nothing asks, and on KDE `decryptStringAsync` can't open a key that `encryptString` stored (electron/electron#55760).
   */
  async get(url: string): Promise<string | null> {
    const s = this.read()[url];
    if (!s) return null;
    const enc = Buffer.from(s.enc, "base64");
    try { return this.platform === "darwin" ? (await this.ss.decryptStringAsync(enc)).result : this.ss.decryptString(enc); } catch { return null; }
  }

  /** Every change to the file runs here, one at a time, reading the file afresh, so no change overwrites another. */
  private chain: Promise<unknown> = Promise.resolve();
  private mutate<R>(fn: () => Promise<R>): Promise<R> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => {});
    return run;
  }

  /**
   * Validate, then store. `validate` gets the candidate key and must make only read-only calls; it runs
   * outside the write lock (it can be slow), and `stillWanted` is asked afterwards, inside the lock, so a
   * cancelled or superseded save never writes. The key is written only when `validate` returns ok and protection is available; otherwise, or when the file can't be written, the previous key stays.
   */
  async save<T extends { ok: boolean }>(url: string, key: string, validate: (key: string) => Promise<T>, stillWanted: () => boolean = () => true): Promise<{ stored: boolean; result: T | null; reason?: string }> {
    const k = key.trim();
    if (!k) return { stored: false, result: null, reason: "No key entered." };
    const prot = protectionOf(this.ss, this.platform);
    if (!prot.ok) return { stored: false, result: null, reason: prot.reason };
    const result = await validate(k);
    if (!result.ok) return { stored: false, result };
    return this.mutate(async () => {
      if (!stillWanted()) return { stored: false, result, reason: "Cancelled; the key was not saved." };
      const disk = this.read();
      disk[url] = { enc: this.ss.encryptString(k).toString("base64"), last4: k.length < 12 ? "****" : k.slice(-4), savedAt: Date.now() };
      try { await this.store.write(HUB_KEY_FILE, disk); }
      catch { return { stored: false, result, reason: "Couldn't save the key." }; }
      return { stored: true, result };
    });
  }

  remove(url: string): Promise<void> {
    return this.mutate(async () => {
      const disk = this.read();
      delete disk[url];
      await this.store.write(HUB_KEY_FILE, disk);
    });
  }
}

/** Remove any occurrence of the key (and common header forms) from text before it is shown or logged. */
export function redact(text: string, key: string): string {
  if (!key) return text;
  let out = text.split(key).join("[key]");
  if (key.length > 8) out = out.split(key.slice(0, 12)).join("[key]");
  return out;
}

/** This install's secret for naming accounts by a keyed hash: made once, kept in `file`. */
export function installKey(file: string, failed: (message: string) => void): Buffer {
  try { const k = readFileSync(file); if (k.length === 32) return k; } catch { /* first use */ }
  const key = randomBytes(32);
  try { writeFileSync(file, key, { mode: 0o600 }); } catch (e) { failed((e as Error).message); }
  return key;
}
