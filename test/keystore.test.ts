import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HUB_KEY_FILE, KeyStore, protectionOf, redact, type SafeStorageLike } from "../src/main/accounts/keystore";
import { JsonStore } from "../src/main/store";

const fakeSS = (backend = "gnome_libsecret", available = true): SafeStorageLike => ({
  isEncryptionAvailable: () => available,
  getSelectedStorageBackend: () => backend,
  encryptString: (s) => Buffer.from([...Buffer.from(s)].map((b) => b ^ 0x5a)),
  decryptString: (b) => Buffer.from([...b].map((x) => x ^ 0x5a)).toString(),
});
const KEY = "mgmt-0123456789abcdefSECRET9f2a";
const [A, B, C] = ["https://a.example", "https://b.example", "https://c.example"];
const ok = async () => ({ ok: true });
const bad = async () => ({ ok: false });
const fresh = (ss = fakeSS()) => { const dir = mkdtempSync(join(tmpdir(), "toolstat-keys-")); return { dir, ks: new KeyStore(new JsonStore(dir), ss, "linux") }; };

describe("key store", () => {
  it("a damaged entry cannot block the account page or expose more than the key suffix", async () => {
    const { dir, ks } = fresh();
    await ks.save(A, KEY, ok);
    const file = join(dir, HUB_KEY_FILE);
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), [B]: null, [C]: { last4: KEY } }));
    expect(ks.list()).toEqual([{ url: A, last4: "9f2a" }]);
    expect(ks.has(C)).toBe(false);
  });
  it("refuses basic_text, unknown and unavailable encryption", () => {
    expect(protectionOf(fakeSS("basic_text"), "linux").ok).toBe(false);
    expect(protectionOf(fakeSS("unknown"), "linux").ok).toBe(false);
    expect(protectionOf(fakeSS("gnome_libsecret", false), "linux").ok).toBe(false);
    expect(protectionOf(fakeSS("kwallet6"), "linux").ok).toBe(true);
  });

  it("does not store anything when protection is missing", async () => {
    const { dir, ks } = fresh(fakeSS("basic_text"));
    const r = await ks.save(A, KEY, ok);
    expect(r.stored).toBe(false);
    expect(r.result).toBeNull(); // not even validated: no network call with an unstorable key
    expect(() => readFileSync(join(dir, HUB_KEY_FILE))).toThrow();
  });

  it("stores only after validation passes; the file never holds the plain key", async () => {
    const { dir, ks } = fresh();
    expect((await ks.save(A, KEY, ok)).stored).toBe(true);
    const disk = readFileSync(join(dir, HUB_KEY_FILE), "utf8");
    expect(disk).not.toContain("SECRET");
    expect(ks.get(A)).toBe(KEY);
    expect(ks.list()).toEqual([{ url: A, last4: "9f2a" }]);
  });

  it("a failed validation keeps the previous key", async () => {
    const { ks } = fresh();
    await ks.save(B, "mgmt-OLDKEY-1111", ok);
    const r = await ks.save(B, "mgmt-NEWKEY-2222", bad);
    expect(r.stored).toBe(false);
    expect(ks.get(B)).toBe("mgmt-OLDKEY-1111");
  });

  it("removes a key", async () => {
    const { ks } = fresh();
    await ks.save(C, "mgmt-XYZ", ok);
    await ks.remove(C);
    expect(ks.has(C)).toBe(false);
    expect(ks.get(C)).toBeNull();
  });

  it("redacts the key from text", () => {
    expect(redact(`401 for ${KEY}: invalid`, KEY)).toBe("401 for [key]: invalid");
  });
});

describe("concurrent and cancelled saves", () => {
  it("keeps keys saved concurrently", async () => {
    const { ks } = fresh();
    await Promise.all([ks.save(B, "fixture-key-a", ok), ks.save(C, "fixture-key-b", ok), ks.save(A, "fixture-key-c", ok)]);
    expect(ks.list().map((x) => x.url).sort()).toEqual([A, B, C]);
  });

  it("a slow save finishing after a remove of another hub doesn't bring that key back", async () => {
    const { ks } = fresh();
    await ks.save(C, "old-anthropic", ok);
    let release!: () => void;
    const slow = ks.save(B, "slow-openai", () => new Promise<{ ok: boolean }>((r) => { release = () => r({ ok: true }); }));
    await ks.remove(C);
    release();
    await slow;
    expect(ks.list().map((x) => x.url)).toEqual([B]);
  });

  it("a cancelled save never stores its key, even when validation succeeds later", async () => {
    const { ks } = fresh();
    expect(await ks.save(B, "late-key-1234", ok, () => false)).toMatchObject({ stored: false, reason: "Cancelled; the key was not saved." });
    expect(ks.list()).toEqual([]);
  });

  it("a newer save for the same hub supersedes an older one still being checked", async () => {
    const { ks } = fresh();
    let current = "first";
    let releaseFirst!: () => void;
    const first = ks.save(B, "first-key", () => new Promise<{ ok: boolean }>((r) => { releaseFirst = () => r({ ok: true }); }), () => current === "first");
    current = "second";
    await ks.save(B, "second-key", ok, () => current === "second");
    releaseFirst();
    expect((await first).stored).toBe(false);
    expect(ks.get(B)).toBe("second-key");
  });
});
