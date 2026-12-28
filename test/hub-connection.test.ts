import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { KeyStore } from "../src/main/accounts/keystore";
import type { HubFetch } from "../src/main/limits/hub";
import { limitSources } from "../src/main/limits/hub";
import { HubConnection } from "../src/main/limits/hub-connection";
import { limitReader } from "../src/main/limits/read";
import { Log } from "../src/main/log";
import { JsonStore } from "../src/main/store";
import type { LimitSourceId, ToolId, ToolInfo } from "../src/shared/types";
import { fakeSafeStorage } from "./safe-storage";

const KEY = "mgmt-0123456789-SECRETKEY-abcd", URL_A = "https://hub.example:8317";
const fixture = (name: string) => JSON.parse(readFileSync(join(__dirname, "fakes", "hub", name), "utf8"));
const fake = (name: string) => join(resolve(__dirname, "fakes"), process.platform === "win32" ? `${name}.cmd` : name);

function setup(opts: { answer?: () => { status: number; json: unknown } | Promise<{ status: number; json: unknown }>; url?: string | null; saved?: string[] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "toolstat-hubc-"));
  const state = { url: opts.url ?? null, changes: [] as boolean[] };
  const list = opts.answer ?? (() => ({ status: 200, json: fixture("accounts.json") }));
  const f: HubFetch = async (url) => {
    const u = fixture("claude.json");
    const r = url.endsWith("/credentials") ? await list() : { status: 200, json: { status_code: u.status_code, header: {}, body: JSON.stringify(u.body) } };
    return { status: r.status, json: async () => r.json };
  };
  const keys = new KeyStore(new JsonStore(dir), fakeSafeStorage(), "linux"), log = new Log(join(dir, "logs"));
  const make = (from = keys) => new HubConnection({ keys: from, url: () => state.url, setUrl: async (u) => { state.url = u; }, saved: opts.saved ?? [], hashKey: () => Buffer.alloc(32, 7), onChange: (a) => state.changes.push(a), log, fetch: f });
  return { dir, state, keys, log, make, logged: () => { try { return readFileSync(log.file, "utf8"); } catch { return ""; } } };
}

describe("the hub connection", () => {
  it("connects, reads an account and is removed, with no key or email in the log", async () => {
    const s = setup(), hub = s.make();
    expect(await hub.connect(URL_A, KEY, "r1")).toEqual({ ok: true, accounts: hub.entries.length });
    expect(hub.state()).toMatchObject({ url: URL_A, keyLast4: "abcd", error: null, checkedAt: expect.any(Number) });
    expect([hub.unlisted, s.state.changes]).toEqual([false, [true]]);
    const claude = hub.entries.find((a) => a.tool === "claude")!;
    const read = limitReader({ hub, ready: () => null, wanted: () => true, tool: () => null, home: () => undefined, dataDir: s.dir, appVersion: "0", hashKey: () => Buffer.alloc(32, 7), log: s.log });
    expect((await read(claude.source, new AbortController().signal)).state.kind).toBe("rows");
    expect(s.logged()).toContain('"limit-check"');
    expect(s.logged()).not.toMatch(/SECRETKEY|@/);
    await hub.remove();
    expect([s.state.url, s.keys.list(), hub.entries, hub.state().keyLast4]).toEqual([null, [], [], null]);
  });

  it("a refused key, a bad address or a cancelled connect saves nothing and keeps the earlier connection", async () => {
    const refused = setup({ answer: () => ({ status: 401, json: {} }) });
    expect(await refused.make().connect(URL_A, KEY, "r1")).toEqual({ ok: false, reason: "The hub refused the management key." });
    expect([refused.state.url, refused.keys.list()]).toEqual([null, []]);
    expect(await refused.make().connect("http://hub.example", KEY, "r1")).toMatchObject({ ok: false, reason: expect.stringContaining("https://") });
    let release!: () => void;
    const slow = setup({ answer: () => new Promise((r) => { release = () => r({ status: 200, json: fixture("accounts.json") }); }) }), hub = slow.make();
    const pending = hub.connect(URL_A, KEY, "r1");
    await new Promise((r) => setTimeout(r, 5));
    hub.cancel("r1");
    release();
    expect(await pending).toMatchObject({ ok: false, reason: "Cancelled; the key was not saved." });
    expect([slow.state.url, slow.keys.list()]).toEqual([null, []]);
  });

  it("draws saved accounts until the first list, which reads wait for; a failed list keeps them", async () => {
    const saved = ["claude", "hub:claude:claude-1"], s = setup({ answer: () => ({ status: 503, json: {} }), url: URL_A, saved });
    await s.keys.save(URL_A, KEY, async () => ({ ok: true }));
    const hub = s.make();
    expect(hub.state()).toMatchObject({ checkedAt: null, accounts: [{ source: "hub:claude:claude-1" }] });
    hub.start(() => 5);
    const read = limitReader({ hub, ready: () => null, wanted: () => true, tool: () => null, home: () => undefined, dataDir: s.dir, appVersion: "0", hashKey: () => Buffer.alloc(32, 7), log: s.log });
    expect((await read("hub:claude:claude-1", new AbortController().signal)).state.kind).toBe("error");
    expect([hub.unlisted, hub.state().error, hub.entries.length]).toEqual([true, "The hub answered HTTP 503.", 1]);
  });

  it("moving to another hub drops the old hub's key", async () => {
    const s = setup(), hub = s.make();
    await hub.connect(URL_A, KEY, "r1");
    await hub.connect("https://other.example", KEY, "r2");
    expect([s.state.url, s.keys.list().map((k) => k.url)]).toEqual(["https://other.example", ["https://other.example"]]);
  });
  it("keeps old saved rows stable but separates a reused index across hubs, accounts and restarts", async () => {
    let email = "one@example.com";
    const saved = ["hub:claude:slot"], setupHub = setup({ url: URL_A, saved, answer: () => ({ status: 200, json: { files: [{ provider: "claude", auth_index: "slot", id: email, email }] } }) });
    await setupHub.keys.save(URL_A, KEY, async () => ({ ok: true }));
    const hub = setupHub.make();
    await hub.connect(URL_A, KEY, "one");
    expect(hub.entries[0].source).toBe(saved[0]);
    const other = "https://other.example";
    await hub.connect(other, KEY, "two");
    const second = hub.entries[0].source;
    expect(second).not.toBe(saved[0]);
    expect(hub.entries[0].authIndex).toBe("slot");
    email = "two@example.com";
    await hub.connect(other, KEY, "three");
    const third = hub.entries[0].source;
    expect(third).not.toBe(second);
    expect(third).not.toContain("@");
    saved[0] = third;
    const restart = setupHub.make();
    await restart.connect(other, KEY, "again");
    expect(restart.entries[0].source).toBe(third);
    expect((await restart.read(third)).state.kind).toBe("rows");
  });
});

describe("one check of an installed tool", () => {
  afterEach(() => { delete process.env.FAKE_MODE; delete process.env.FAKE_LOG; });
  const info = (t: ToolId): ToolInfo => ({ tool: t, found: t !== "kimi", path: t === "kimi" ? null : fake(t === "antigravity" ? "agy" : t), version: "9.9.9" });
  function reader(hubbed: LimitSourceId[] = []) {
    const s = setup({ url: hubbed.length ? URL_A : null, saved: hubbed });
    if (hubbed.length) writeFileSync(join(s.dir, "hub-key.json"), JSON.stringify({ [URL_A]: { enc: "", last4: "abcd", savedAt: 1 } }));
    const log = join(s.dir, "fake.txt");
    process.env.FAKE_LOG = log;
    const hub = s.make();
    const read = limitReader({ hub, ready: async () => {}, wanted: (x) => limitSources([x], hub.entries).includes(x), tool: info, home: (x) => (x.includes("@") ? join(s.dir, "second") : undefined), dataDir: s.dir, appVersion: "0", hashKey: () => Buffer.alloc(32, 7), log: s.log });
    return { s, run: (x: LimitSourceId) => read(x, new AbortController().signal), asked: () => { try { return readFileSync(log, "utf8"); } catch { return ""; } } };
  }

  it("on a Mac that asks for the password, nothing waits for the answer, and the hub is read after it", async () => {
    const s = setup({ url: URL_A });
    await s.keys.save(URL_A, KEY, async () => ({ ok: true }));
    let answer!: () => void;
    const asked = new Promise<void>((r) => { answer = r; }), ss = fakeSafeStorage();
    const mac = new KeyStore(new JsonStore(s.dir), { ...ss, decryptString: () => { throw new Error("this call holds the whole app"); }, decryptStringAsync: async (b) => { await asked; return ss.decryptStringAsync(b); } }, "darwin");
    const hub = s.make(mac);
    hub.start(() => 5);
    await new Promise((r) => setTimeout(r, 5));
    expect([hub.unlisted, hub.state()]).toEqual([true, expect.objectContaining({ keyLast4: "abcd", error: null })]);
    answer();
    await hub.listed;
    expect(hub.entries.length).toBeGreaterThan(0);
  });

  it("ends at once when it is cancelled while it still waits for the tools to be found", async () => {
    const s = setup(), stop = new AbortController(), tool = () => null;
    const read = limitReader({ hub: s.make(), ready: () => new Promise(() => {}), wanted: () => true, tool, home: () => undefined, dataDir: s.dir, appVersion: "0", hashKey: () => Buffer.alloc(32, 7), log: s.log });
    const r = read("codex", stop.signal);
    stop.abort();
    await expect(r).rejects.toThrow("cancelled");
  });

  it("logs outcome, time and version, and an unreadable reply's field names, with no account in the line", async () => {
    process.env.FAKE_MODE = "garbled";
    const r = reader();
    expect(await r.run("claude")).toMatchObject({ state: { kind: "unrecognised" }, fields: ["limits"], defaultSignIn: true });
    process.env.FAKE_MODE = "rows";
    expect(await r.run("codex")).toMatchObject({ state: { kind: "rows" }, version: "0.163.0" });
    const lines = r.s.logged().trim().split("\n").map((l) => JSON.parse(l));
    expect(lines).toEqual([
      { at: expect.any(String), level: "warn", event: "limit-check", tool: "claude", state: "unrecognised", ms: expect.any(Number), version: expect.anything(), fields: ["limits"] },
      { at: expect.any(String), level: "info", event: "limit-check", tool: "codex", state: "rows", ms: expect.any(Number), version: "0.163.0" },
    ]);
    expect(r.s.logged()).not.toContain("@");
  });

  it("an unexpected Claude version or field name cannot put an email in the log or diagnostics", async () => {
    process.env.FAKE_MODE = "private-fields";
    const r = reader();
    const reply = await r.run("claude");
    expect(reply.state.kind).toBe("unrecognised");
    expect(r.s.logged()).not.toContain("@");
    expect(JSON.stringify(reply)).not.toContain("@");
  });

  it("a second Claude Code folder is not the default sign-in, and a missing tool starts and logs nothing", async () => {
    process.env.FAKE_MODE = "rows";
    const r = reader();
    expect(await r.run("claude@b")).not.toHaveProperty("defaultSignIn");
    const before = r.s.logged();
    expect(await r.run("kimi")).toEqual({ state: { kind: "not-found" }, version: null });
    expect(r.s.logged()).toBe(before);
  });

  it("agy is not asked while the hub lists an Antigravity account", async () => {
    const r = reader(["hub:antigravity:idx-1"]);
    expect((await r.run("antigravity")).state.kind).toBe("not-found");
    expect(r.asked()).toBe("");
  });

  it("Grok is asked without its update check", async () => {
    process.env.FAKE_MODE = "rows";
    const r = reader();
    expect((await r.run("grok")).state.kind).toBe("rows");
    expect(r.asked()).toContain("NOUPDATE 1");
  });
});
