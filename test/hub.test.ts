import { second, signIns } from "./sign-ins";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { HUB_KEY_FILE, KeyStore, type SafeStorageLike } from "../src/main/accounts/keystore";
import { accountHash } from "../src/main/limits/claude";
import { LimitHistory } from "../src/main/limits/history";
import { hubCall, hubRetryMs, limitsToSave, listHubAccounts, normalizeHubAntigravity, normalizeHubClaude, normalizeHubCodex, normalizeHubKimi, parseHubUrl, readHubAccount, savedHubEntries, type HubEntry, type HubFetch } from "../src/main/limits/hub";
import { Poller } from "../src/main/limits/poller";
import { JsonStore } from "../src/main/store";
import { emptyScope, newElement } from "../src/shared/dashboards";
import { chipName, limitLines } from "../src/shared/limit-rows";
import { sourceTool, type AppSnapshot, type HubAccount, type HubTool, type LimitReading, type LimitSourceId, type LimitState, type LimitToolId, type ToolLimitStatus } from "../src/shared/types";

(globalThis as any).window = { toolstat: {} };
const { HubSettings } = await import("../src/renderer/src/accounts");
const { ToolLimits } = await import("../src/renderer/src/views/Limits");
const { Widget } = await import("../src/renderer/src/dash/Dashboard");

const KEY = "mgmt-0123456789-SECRETKEY-abcd";
const listed = (s: LimitSourceId) => savedHubEntries([s]).length > 0;
const HUB = { url: "https://hub.example:8317", key: KEY };
const HASH = Buffer.alloc(32, 7);
const fixture = (name: string) => JSON.parse(readFileSync(join(__dirname, "fakes", "hub", name), "utf8"));
/** The hub hands the service's reply back as a string; the fixtures keep it parsed for reading. */
const usage = (name: string) => { const u = fixture(name); return { status: 200, json: { status_code: u.status_code, header: {}, body: JSON.stringify(u.body) } }; };

interface Sent { url: string; method: string; headers: Record<string, string>; body?: any }
function fakeHub(reply: (s: Sent) => { status: number; json: unknown } | Error) {
  const sent: Sent[] = [];
  const f: HubFetch = async (url, init) => {
    const s: Sent = { url, method: init.method, headers: init.headers, ...(init.body ? { body: JSON.parse(init.body) } : {}) };
    sent.push(s);
    const r = reply(s);
    if (r instanceof Error) throw r;
    return { status: r.status, json: async () => r.json };
  };
  return { f, sent };
}

const windows = (s: LimitState) => (s.kind === "rows" ? s.windows.map((w) => [w.id, w.usedPercent]) : s);

describe("hub usage pages read as the direct route's windows", () => {
  it("keeps named Claude model windows when the hub sends no limits array", () => {
    const state = normalizeHubClaude({ five_hour: { utilization: 25 }, model_scoped: [{ display_name: "Fable", utilization: 72 }] });
    expect(windows(state)).toEqual([["session:0", 25], ["weekly_scoped:Fable", 72]]);
  });
  it("Claude: session, weekly and weekly Fable, with the same ids the direct route uses, and no credits row for credits never turned on", () => {
    const s = normalizeHubClaude(fixture("claude.json").body);
    expect(windows(s)).toEqual([["session:0", 10], ["weekly_all:1", 20], ["weekly_scoped:Fable", 10]]);
    if (s.kind !== "rows") throw new Error("rows expected");
    expect(s.windows[0].resetsAt).toBe(Date.parse("2026-11-06T18:00:00.123456+00:00"));
    expect(s.windows[2].label).toBe("Weekly, Fable");
  });

  it("Claude: no 5-hour row when the page reports none, and credits turned off read as Off", () => {
    const s = normalizeHubClaude(fixture("claude-credits-off.json").body);
    expect(windows(s)).toEqual([["weekly_all:1", 75], ["weekly_scoped:Fable", 90], ["credits", null]]);
    if (s.kind === "rows") expect(s.windows[2].note).toBe("Off");
  });

  it("Claude: the Limits page draws credits turned off as Off with why in the hover, and draws no credits line where credits were never turned on", () => {
    const line = (file: string) => {
      const r: LimitReading = { tool: "claude", state: normalizeHubClaude(fixture(file).body), observedAt: Date.now(), toolVersion: null };
      const limits = { "hub:claude:a": { tool: "claude", source: "hub:claude:a", lastGood: r, lastAttempt: r, checking: false, nextCheckAt: null, consecutiveFailures: 0 } };
      return renderToStaticMarkup(createElement(ToolLimits, { snap: { limits, settings: { limitIntervalMin: 5, hiddenLimits: [] } } as unknown as AppSnapshot, id: "claude", source: "hub:claude:a", account: "Hub", now: Date.now() }));
    };
    expect(line("claude.json")).not.toContain("Credits");
    const off = line("claude-credits-off.json");
    expect(off).toContain('<span class="lwin">Credits</span>');
    expect(off).toContain(">Off</span>");
    expect(off).toMatch(/title="Off · out of credits"[^>]*>Off<\/span>/);
    expect(off).not.toContain("$0.00");
  });

  it("Claude: a page with no windows is a failed reading, not an account without limits", () => {
    expect(normalizeHubClaude({ five_hour: null, seven_day: null, limits: [] }).kind).toBe("error");
  });

  it("Codex: the weekly window, its plan and its reset", () => {
    expect(normalizeHubCodex(fixture("codex.json").body)).toEqual({
      kind: "rows",
      windows: [{ id: "codex:primary", label: "Weekly", usedPercent: 40, resetsAt: 1794312000000, windowMins: 10080 }],
    });
    expect(normalizeHubCodex({ plan_type: "plus", rate_limit: null }).kind).toBe("no-limits");
  });

  it("Kimi: the 5-hour and weekly windows, with the Kimi Code CLI's window ids", () => {
    expect(normalizeHubKimi(fixture("kimi.json").body)).toEqual({
      kind: "rows",
      windows: [
        { id: "kimi:limit5h", label: "Session (5 hours)", usedPercent: 0, resetsAt: Date.parse("2026-11-06T18:00:00Z"), windowMins: 300 },
        { id: "kimi:limit7d", label: "Weekly", usedPercent: 75.25, resetsAt: Date.parse("2026-11-08T12:00:00Z"), windowMins: 10080 },
      ],
    });
  });

  it("Antigravity: each bucket of each model group, as used percent", () => {
    expect(normalizeHubAntigravity(fixture("antigravity.json").body)).toEqual({
      kind: "rows",
      windows: [{ id: "ag:gemini-weekly", label: "Weekly, Gemini Models", usedPercent: 0, resetsAt: Date.parse("2026-11-13T12:00:00Z"), windowMins: 10080 }],
    });
    const two = normalizeHubAntigravity({ groups: [
      { displayName: "Gemini Models", buckets: [{ bucketId: "gemini-5h", window: "5h", resetTime: "2026-11-06T20:00:00Z", remainingFraction: 0.75 }] },
      { displayName: "Claude and GPT Models", buckets: [
        { bucketId: "other-weekly", window: "weekly", resetTime: "2026-11-13T12:00:00Z", remainingFraction: 0.4 },
        { bucketId: "other-daily", displayName: "Daily Limit Remaining", window: "daily", remainingFraction: 0 },
        { bucketId: "no-fraction", window: "weekly" },
        { bucketId: "switched-off", window: "weekly", resetTime: "2026-11-13T12:00:00Z", remainingFraction: 1, disabled: true },
      ] },
    ] });
    if (two.kind !== "rows") throw new Error("rows expected");
    expect(two.windows.map((w) => [w.id, w.label, w.usedPercent, w.windowMins])).toEqual([
      ["ag:gemini-5h", "Session (5 hours), Gemini Models", 25, 300],
      ["ag:other-weekly", "Weekly, Claude and GPT Models", 60, 10080],
      ["ag:other-daily", "Daily Limit Remaining, Claude and GPT Models", 100, null],
    ]);
    expect(normalizeHubAntigravity({ groups: [] }).kind).toBe("no-limits");
    expect(normalizeHubAntigravity({}).kind).toBe("unrecognised");
  });
});

describe("hub account list", () => {
  it("rejects two different accounts at one index instead of showing the first one's readings twice", async () => {
    const files = ["a", "b"].map((id) => ({ id, provider: "claude", auth_index: "same" }));
    const { f } = fakeHub(() => ({ status: 200, json: { files } }));
    await expect(listHubAccounts(HUB, f)).rejects.toThrow(/same index/);
  });
  it("lists every switched-on account but Meta's, named by label", async () => {
    const files = fixture("accounts.json");
    files.files.push({ ...files.files[1], id: "off@example.com", auth_index: "off-1", disabled: true });
    files.files.push({ ...files.files[0], id: "ag-status-disabled", auth_index: "ag-2", status: "disabled", disabled: false });
    files.files.push({ ...files.files[1], id: "odd-index", auth_index: "ben@example.com" });
    const { f, sent } = fakeHub(() => ({ status: 200, json: files }));
    const list = await listHubAccounts(HUB, f);
    expect(list.map((a) => [a.source, a.tool, a.name])).toEqual([
      ["hub:antigravity:ag-1", "antigravity", "ada@example.com"],
      ["hub:claude:claude-1", "claude", "ben@example.com"],
      ["hub:claude:claude-2", "claude", "ada@example.com"],
      ["hub:codex:codex-1", "codex", "ada@example.com"],
      ["hub:kimi:kimi-1", "kimi", "My Kimi plan"],
      ["hub:grok:xai-1", "grok", "cleo@example.com"],
      ["hub:antigravity:ag-2", "antigravity", "ada@example.com"],
    ]);
    expect(list[0].projectId).toBe("made-up-project");
    expect(list[3].chatgptAccountId).toBe("made-up-account");
    expect(sent).toEqual([{ url: "https://hub.example:8317/v8/management/credentials", method: "GET", headers: { Authorization: `Bearer ${KEY}` } }]);
  });

  it("reads a hub from before v8 at its old addresses, and asks only the new ones of a hub that has them", async () => {
    const hubWith = (version: string) => fakeHub((s) => (!s.url.includes(`/${version}/`) ? { status: 404, json: {} } : s.method === "GET" ? { status: 200, json: fixture("accounts.json") } : usage("claude.json")));
    for (const [version, asked] of [["v8", ["/v8/management/credentials", "/v8/management/requests/api-call"]], ["v0", ["/v8/management/credentials", "/v0/management/auth-files", "/v8/management/requests/api-call", "/v0/management/api-call"]]] as const) {
      const { f, sent } = hubWith(version);
      const claude = (await listHubAccounts(HUB, f)).find((a) => a.tool === "claude")!;
      expect((await readHubAccount(HUB, claude, HASH, undefined, f)).state.kind).toBe("rows");
      expect(sent.map((s) => new URL(s.url).pathname)).toEqual(asked);
    }
  });

  it("does not try a refused key a second time at the old address", async () => {
    const { f, sent } = fakeHub(() => ({ status: 401, json: {} }));
    await expect(listHubAccounts(HUB, f)).rejects.toThrow("refused the management key");
    expect(sent).toHaveLength(1);
  });

  it("names an account by email, then id, when the hub gives no label", async () => {
    const { f } = fakeHub(() => ({ status: 200, json: { files: [{ id: "a1", auth_index: "1", provider: "codex", email: "e@example.com" }, { id: "a2", auth_index: "2", provider: "claude" }] } }));
    expect((await listHubAccounts(HUB, f)).map((a) => a.name)).toEqual(["e@example.com", "a2"]);
  });
});

describe("no email on disk", () => {
  it("a full hub cycle keeps no email in limits.json or limit-history.json", async () => {
    const dir = mkdtempSync(join(tmpdir(), "toolstat-hub-disk-"));
    const store = new JsonStore(dir);
    const pages: [string, string][] = [["anthropic.com", "claude.json"], ["chatgpt.com", "codex.json"], ["kimi.com", "kimi.json"], ["grok.com", "grok.json"], ["googleapis.com", "antigravity.json"]];
    const { f } = fakeHub((s) => (s.url.endsWith("/credentials") ? { status: 200, json: fixture("accounts.json") } : usage(pages.find(([host]) => s.body.url.includes(host))![1])));
    const list = await listHubAccounts(HUB, f);
    const history = new LimitHistory(store);
    const writes: Promise<void>[] = [];
    const poller = new Poller({
      tools: list.map((a) => a.source), intervalMin: () => 5, minGapMs: 0,
      read: async (source, signal) => { const r = await readHubAccount(HUB, list.find((a) => a.source === source)!, HASH, signal, f); return { state: r.state, version: null, ...(r.account ? { account: r.account } : {}) }; },
      onChange: (limits) => { history.record(limits); writes.push(store.write("limits.json", limitsToSave(limits, { "hub:claude:ben@example.com": null }, listed))); },
    });
    poller.refresh();
    await vi.waitFor(() => expect(Object.values(poller.snapshot()).every((s) => s.lastAttempt?.state.kind === "rows")).toBe(true));
    await Promise.all(writes);
    const limits = readFileSync(join(dir, "limits.json"), "utf8"), points = readFileSync(join(dir, "limit-history.json"), "utf8");
    expect(Object.keys(JSON.parse(limits))).toHaveLength(list.length);
    expect(Object.keys(JSON.parse(points)).length).toBeGreaterThan(0);
    expect(limits).not.toContain("@");
    expect(points).not.toContain("@");
  });
});

describe("a hub that doesn't answer at start", () => {
  const reading = (minsAgo: number): LimitReading => ({ tool: "claude", state: normalizeHubClaude(fixture("claude.json").body), observedAt: Date.now() - minsAgo * 60e3, toolVersion: null });
  const st = (source: LimitSourceId, lastGood: LimitReading | null): ToolLimitStatus => ({ tool: sourceTool(source), source, lastGood, lastAttempt: null, checking: false, nextCheckAt: null, consecutiveFailures: 0 });

  it("draws each account saved in limits.json at once, named only Hub, and never one whose key holds an email", () => {
    const seeded = savedHubEntries(["claude", "claude@/h/.claude-second", "hub:claude:claude-1", "hub:kimi:person@example.com", "hub:meta:meta-1", "hub:grok:xai-1"]);
    expect(seeded).toEqual([
      { source: "hub:claude:claude-1", tool: "claude", name: "", authIndex: "claude-1", seeded: true },
      { source: "hub:grok:xai-1", tool: "grok", name: "", authIndex: "xai-1", seeded: true },
    ]);
    const snap = { toolAccounts: signIns(), limits: { "hub:claude:claude-1": st("hub:claude:claude-1", reading(3)) }, hub: { url: HUB.url, keyLast4: "abcd", checkedAt: null, error: null, accounts: seeded } } as unknown as AppSnapshot;
    expect(limitLines(snap, "claude").at(-1)).toEqual({ source: "hub:claude:claude-1", tool: "claude", account: "Hub" });
  });

  it("a seeded account isn't read while the list fails: its row keeps the last reading with Latest check failed", async () => {
    const [a] = savedHubEntries(["hub:claude:claude-1"]);
    const { f, sent } = fakeHub(() => usage("claude.json"));
    const poller = new Poller({ tools: [a.source], initial: { [a.source]: reading(3) }, intervalMin: () => 5, onChange: () => {}, read: async (_s, signal) => ({ ...(await readHubAccount(HUB, a, HASH, signal, f)), version: null }) });
    poller.refresh();
    await vi.waitFor(() => expect(poller.snapshot()[a.source].lastAttempt?.state.kind).toBe("error"));
    expect(sent).toEqual([]);
    const snap = { limits: poller.snapshot(), settings: { limitIntervalMin: 5, hiddenLimits: [] } } as unknown as AppSnapshot;
    const html = renderToStaticMarkup(createElement(ToolLimits, { snap, id: "claude", source: a.source, account: "Hub", now: Date.now() }));
    expect(html).toContain("Latest check failed. Showing the reading from 3 min ago.");
    expect(html).toContain("Claude Code (Hub) Weekly, Fable");
  });

  it("retries a failed list after a minute, doubling up to the limit interval", () => {
    expect([1, 2, 3, 4, 5].map((n) => hubRetryMs(n, 5) / 1000)).toEqual([60, 120, 240, 300, 300]);
    expect(hubRetryMs(7, 60) / 60e3).toBe(60);
    expect(hubRetryMs(0, 15) / 60e3).toBe(15);
  });

  it("limits.json keeps the saved hub readings until the hub lists its accounts, then only the listed ones", () => {
    const old = reading(30), now = reading(0);
    const saved = { codex: old, "hub:claude:claude-1": old, "hub:codex:codex-1": old, "hub:kimi:person@example.com": old };
    const limits = { codex: st("codex", now), "hub:claude:claude-1": st("hub:claude:claude-1", now) } as unknown as Record<LimitSourceId, ToolLimitStatus>;
    const unlisted = limitsToSave(limits, saved, listed);
    expect(Object.keys(unlisted)).toEqual(["codex", "hub:claude:claude-1", "hub:codex:codex-1"]);
    expect(unlisted["hub:claude:claude-1"]).toBe(now);
    expect(unlisted["hub:codex:codex-1"]).toBe(old);
    expect(Object.keys(limitsToSave(limits, saved, () => false))).toEqual(["codex", "hub:claude:claude-1"]);
  });
});

describe("hub failures, in plain words and without the key", () => {
  it("a hub that stalls partway through the body reports a timeout, not bad JSON", async () => {
    const timer = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(timer.signal);
    try {
      const f: HubFetch = async () => new Response(new ReadableStream({
        pull(c) { timer.abort(); c.error(timer.signal.reason); },
      }));
      await expect(listHubAccounts(HUB, f)).rejects.toThrow(/15 seconds/);
    } finally { timeout.mockRestore(); }
  });
  it("stops a huge streamed account list without reading it to the end", async () => {
    let stopped = false, chunks = 0;
    const chunk = new Uint8Array(1024 * 1024).fill(32);
    const f: HubFetch = async () => new Response(new ReadableStream({
      pull(c) {
        if (chunks++ < 12) c.enqueue(chunk);
        else { c.enqueue(new TextEncoder().encode('{"files":[]}')); c.close(); }
      },
      cancel() { stopped = true; },
    }));
    await expect(listHubAccounts(HUB, f)).rejects.toThrow(/too large/);
    expect(stopped).toBe(true);
  });
  it("closes an unused reply before trying the older address, and closes a refusal too", async () => {
    let closed = 0;
    const f: HubFetch = async (url) => new Response(new ReadableStream({ cancel() { closed++; } }), { status: url.includes("/v8/") ? 404 : 401 });
    await expect(listHubAccounts(HUB, f)).rejects.toThrow(/refused/);
    expect(closed).toBe(2);
  });
  const errors: string[] = [];
  const failure = async (p: Promise<unknown>) => { const e = await p.then(() => null, (x: Error) => x.message); errors.push(String(e)); return e; };

  it("a wrong management key", async () => {
    const { f } = fakeHub(() => ({ status: 401, json: { error: "invalid management key" } }));
    expect(await failure(listHubAccounts(HUB, f))).toBe("The hub refused the management key.");
  });

  it("a hub that doesn't allow management from another computer", async () => {
    for (const status of [403, 404]) {
      const { f } = fakeHub(() => ({ status, json: {} }));
      expect(await failure(listHubAccounts(HUB, f))).toContain("remote-management.allow-remote");
    }
  });

  it("an unreachable hub, even when the network error echoes the key", async () => {
    const { f } = fakeHub(() => new TypeError("fetch failed", { cause: { code: `EPROTO Bearer ${KEY}` } }));
    expect(await failure(listHubAccounts(HUB, f))).toMatch(/^Couldn't reach the hub/);
    const r = await readHubAccount(HUB, entry("claude"), HASH, undefined, f);
    expect(r.state.kind).toBe("error");
    if (r.state.kind === "error") errors.push(r.state.detail);
  });

  it("a service that refuses the hub's sign-in reads as signed out", async () => {
    const { status, json } = fixture("unknown-account.json");
    const { f } = fakeHub(() => ({ status, json }));
    const r = await readHubAccount(HUB, entry("claude"), HASH, undefined, f);
    expect(r.state).toEqual({ kind: "signed-out", detail: "The hub's sign-in for this account was refused. Sign it in again on the hub." });
  });

  it("another service error is an error", async () => {
    const { f } = fakeHub(() => ({ status: 200, json: { status_code: 429, body: "" } }));
    const r = await readHubAccount(HUB, entry("codex"), HASH, undefined, f);
    expect(r.state).toEqual({ kind: "error", detail: "ChatGPT answered HTTP 429 through the hub." });
  });

  it("a hub that answers with a redirect: nothing is sent where it points", async () => {
    const listen = (s: Server) => new Promise<string>((ok) => s.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));
    const hits: string[] = [];
    const elsewhere = createServer((req, res) => { hits.push(req.url ?? ""); res.end(JSON.stringify({ files: [] })); });
    const target = await listen(elsewhere);
    const hub = createServer((req, res) => { res.writeHead(302, { Location: `${target}${req.url}` }); res.end(); });
    const url = await listen(hub);
    try {
      expect(await failure(listHubAccounts({ url, key: KEY }))).toMatch(/^Couldn't reach the hub/);
      expect(hits).toEqual([]);
    } finally { hub.close(); elsewhere.close(); }
  });

  it("no error text holds the key", () => {
    expect(errors.length).toBeGreaterThanOrEqual(5);
    for (const e of errors) expect(e).not.toContain(KEY);
  });
});

const entry = (tool: HubTool): HubEntry => ({ source: `hub:${tool}:x`, tool, name: "x", authIndex: `idx-${tool}`, email: "ada@example.com", ...(tool === "codex" ? { chatgptAccountId: "acct-1" } : {}), ...(tool === "antigravity" ? { projectId: "proj-1" } : {}) });

describe("reading one hub account", () => {
  it("asks the hub for Anthropic's usage page with the account's own token, and names the account like the direct route", async () => {
    const { f, sent } = fakeHub(() => usage("claude.json"));
    const r = await readHubAccount(HUB, entry("claude"), HASH, undefined, f);
    expect(windows(r.state)).toEqual([["session:0", 10], ["weekly_all:1", 20], ["weekly_scoped:Fable", 10]]);
    expect(r.account).toBe(accountHash({ email: "ada@example.com" }, HASH));
    expect(sent).toEqual([{
      url: "https://hub.example:8317/v8/management/requests/api-call", method: "POST",
      headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
      body: { auth_index: "idx-claude", method: "GET", url: "https://api.anthropic.com/api/oauth/usage", header: { Authorization: "Bearer $TOKEN$", "anthropic-beta": "oauth-2025-04-20" } },
    }]);
  });

  it("asks for ChatGPT's usage page with the account's workspace", async () => {
    const { f, sent } = fakeHub(() => usage("codex.json"));
    const r = await readHubAccount(HUB, entry("codex"), HASH, undefined, f);
    expect(windows(r.state)).toEqual([["codex:primary", 40]]);
    expect(sent[0].body).toMatchObject({ url: "https://chatgpt.com/backend-api/wham/usage", header: { "Chatgpt-Account-Id": "acct-1", Authorization: "Bearer $TOKEN$" } });
  });

  it("asks for Kimi's usage page", async () => {
    const { f, sent } = fakeHub(() => usage("kimi.json"));
    const r = await readHubAccount(HUB, entry("kimi"), HASH, undefined, f);
    expect(windows(r.state)).toEqual([["kimi:limit5h", 0], ["kimi:limit7d", 75.25]]);
    expect(sent.map((s) => s.body)).toEqual([{ auth_index: "idx-kimi", method: "GET", url: "https://api.kimi.com/coding/v1/usages", header: { Authorization: "Bearer $TOKEN$" } }]);
  });

  it("asks for xAI's billing page and reads it as Grok's own weekly window", async () => {
    const { f, sent } = fakeHub(() => usage("grok.json"));
    const r = await readHubAccount(HUB, entry("grok"), HASH, undefined, f);
    expect(r.state).toEqual({ kind: "rows", windows: [{ id: "grok:period", label: "Weekly", usedPercent: 45, resetsAt: Date.parse("2026-11-10T12:00:00.123Z"), windowMins: 10080 }] });
    expect(sent.map((s) => s.body)).toEqual([{
      auth_index: "idx-grok", method: "GET", url: "https://cli-chat-proxy.grok.com/v1/billing?format=credits",
      header: { Authorization: "Bearer $TOKEN$", "x-xai-token-auth": "xai-grok-cli", accept: "*/*", "user-agent": "Toolstat" },
    }]);
  });

  it("asks for Antigravity's quota summary with the account's project and nothing else", async () => {
    const { f, sent } = fakeHub(() => usage("antigravity.json"));
    const r = await readHubAccount(HUB, entry("antigravity"), HASH, undefined, f);
    expect(windows(r.state)).toEqual([["ag:gemini-weekly", 0]]);
    expect(sent.map((s) => s.body)).toEqual([{
      auth_index: "idx-antigravity", method: "POST", url: "https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary",
      header: { Authorization: "Bearer $TOKEN$", "Content-Type": "application/json", "User-Agent": "antigravity/hub/2.23.0 darwin/arm64" },
      data: JSON.stringify({ project: "proj-1" }),
    }]);
  });

  it("an Antigravity account without a project is read as no limits, without asking", async () => {
    const { f, sent } = fakeHub(() => usage("antigravity.json"));
    const { projectId: _, ...noProject } = entry("antigravity");
    const r = await readHubAccount(HUB, noProject, HASH, undefined, f);
    expect(r.state).toEqual({ kind: "no-limits", detail: "The hub has no project for this Antigravity account." });
    expect(sent).toEqual([]);
  });

  it("a refused sign-in reads as signed out for every new provider", async () => {
    for (const tool of ["kimi", "grok", "antigravity"] as const) {
      const { f } = fakeHub(() => usage("refused.json"));
      expect((await readHubAccount(HUB, entry(tool), HASH, undefined, f)).state).toEqual({ kind: "signed-out", detail: "The hub's sign-in for this account was refused. Sign it in again on the hub." });
    }
  });
});

describe("the hub allowlist", () => {
  it("refuses anything but the account list and the usage pages, before sending", async () => {
    const { f, sent } = fakeHub(() => ({ status: 200, json: {} }));
    const ag = { auth_index: "1", method: "POST", url: "https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary", header: {} };
    const refused = [
      hubCall(HUB, "api-call", { auth_index: "1", method: "GET", url: "https://example.com/steal", header: {} }, f),
      hubCall(HUB, "api-call", { auth_index: "1", method: "POST", url: "https://chatgpt.com/backend-api/wham/usage", header: {} }, f),
      hubCall(HUB, "api-call", { auth_index: "1", method: "GET", url: "https://chatgpt.com/backend-api/wham/usage", header: {}, data: "{}" }, f),
      hubCall(HUB, "api-call", { auth_index: "1", method: "POST", url: "https://api.x.ai/v1/chat/completions", header: {}, data: JSON.stringify({ model: "grok-4", messages: [{ role: "user", content: "ping" }], max_tokens: 1 }) }, f),
      hubCall(HUB, "api-call", { ...ag, data: JSON.stringify({ project: "p", model: "gemini" }) }, f),
      hubCall(HUB, "api-call", { ...ag, data: JSON.stringify({ project: 1 }) }, f),
      hubCall(HUB, "api-call", ag, f),
      hubCall(HUB, "api-call", { ...ag, method: "GET" }, f),
      hubCall(HUB, "auth-files/download", undefined, f),
      hubCall(HUB, "auth-files/download?name=meta.json", undefined, f),
      hubCall(HUB, "reset-quota", { auth_index: "1" }, f),
      hubCall(HUB, "config", undefined, f),
      hubCall(HUB, "auth-files", { name: "x" }, f),
    ];
    for (const p of refused) await expect(p).rejects.toThrow("refused");
    expect(sent).toEqual([]);
    await hubCall(HUB, "auth-files", undefined, f);
    expect(sent).toHaveLength(1);
  });

  it("refuses a usage page whose header isn't the route's own, before sending; Codex may add only its workspace", async () => {
    const { f, sent } = fakeHub(() => ({ status: 200, json: {} }));
    const claude = { auth_index: "1", method: "GET", url: "https://api.anthropic.com/api/oauth/usage", header: { Authorization: "Bearer $TOKEN$", "anthropic-beta": "oauth-2025-04-20" } };
    const codex = { auth_index: "1", method: "GET", url: "https://chatgpt.com/backend-api/wham/usage", header: { Authorization: "Bearer $TOKEN$", "Content-Type": "application/json", "OpenAI-Beta": "codex-1", Originator: "Toolstat", "User-Agent": "Toolstat" } };
    const { header: _, ...noHeader } = claude;
    const refused = [
      { ...claude, header: { ...claude.header, Cookie: "session=1" } },
      { ...claude, header: { ...claude.header, Authorization: "Bearer someone-else" } },
      { ...claude, header: { Authorization: "Bearer $TOKEN$" } },
      { ...claude, header: { ...claude.header, "Chatgpt-Account-Id": "acct-1" } },
      { ...codex, header: { ...codex.header, "Chatgpt-Account-Id": 1 } },
      { ...codex, header: { ...codex.header, "X-Other": "1" } },
      noHeader,
    ];
    for (const body of refused) await expect(hubCall(HUB, "api-call", body, f)).rejects.toThrow("refused");
    expect(sent).toEqual([]);
    for (const body of [claude, codex, { ...codex, header: { ...codex.header, "Chatgpt-Account-Id": "acct-1" } }]) await hubCall(HUB, "api-call", body, f);
    expect(sent).toHaveLength(3);
  });

  it("takes an https address without a user name or password, and http only on this computer", () => {
    expect(parseHubUrl(" https://hub.example.ts.net:8317/v0?x=1 ")).toBe("https://hub.example.ts.net:8317");
    for (const local of ["http://localhost:8317", "http://127.0.0.1:8317", "http://[::1]:8317"]) expect(parseHubUrl(local)).toBe(local);
    for (const bad of ["http://10.0.0.2:8317", "http://hub.example.ts.net:8317", "http://127.0.0.1.example.com:8317", "ftp://hub:8317", "https://me:pw@hub:8317", "https://me@hub:8317", "hub:8317", "", 42]) expect(parseHubUrl(bad)).toBeNull();
  });
});

describe("the hub key's own file", () => {
  const fakeSS: SafeStorageLike = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => "gnome_libsecret",
    encryptString: (s) => Buffer.from([...Buffer.from(s)].map((b) => b ^ 0x5a)),
    decryptString: (b) => Buffer.from([...b].map((x) => x ^ 0x5a)).toString(),
  };

  it("stores the management key encrypted in hub-key.json and leaves the accounts.json of older versions alone", async () => {
    const dir = mkdtempSync(join(tmpdir(), "toolstat-hub-"));
    const accounts = JSON.stringify({ openai: { enc: "x", last4: "1111", savedAt: 1 } });
    writeFileSync(join(dir, "accounts.json"), accounts);
    const hub = new KeyStore(new JsonStore(dir), fakeSS, "linux");
    expect((await hub.save(HUB.url, KEY, async () => ({ ok: true }))).stored).toBe(true);
    expect(readFileSync(join(dir, "accounts.json"), "utf8")).toBe(accounts);
    expect(readFileSync(join(dir, HUB_KEY_FILE), "utf8")).not.toContain("SECRETKEY");
    expect(hub.get(HUB.url)).toBe(KEY);
    await hub.remove(HUB.url);
    expect(hub.list()).toEqual([]);
    expect(existsSync(join(dir, "accounts.json"))).toBe(true);
  });
});

describe("the hub block in Settings", () => {
  const text = (snap: Pick<AppSnapshot, "hub" | "limits">) => renderToStaticMarkup(createElement(HubSettings, { snap, toast: () => {} })).replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

  it("asks for the address and key until connected", () => {
    const t = text({ hub: { url: null, keyLast4: null, accounts: [], checkedAt: null, error: null }, limits: {} as AppSnapshot["limits"] });
    expect(t).toContain("CLIProxyAPI hub Not connected");
    expect(t).toContain("Check and connect");
    expect(t).toContain("CLIProxyAPI is a program some people run");
    expect(t).not.toContain("Cancel");
    expect(t).not.toContain("Remove");
  });

  it("shows the hub, the key's last four, each account's read state and the hub's error", () => {
    const read = (kind: "rows" | "signed-out"): ToolLimitStatus => ({ tool: "claude", source: "hub:claude:a", lastGood: null, checking: false, nextCheckAt: null, consecutiveFailures: 0, lastAttempt: { tool: "claude", state: kind === "rows" ? { kind, windows: [] } : { kind, detail: "x" }, observedAt: 0, toolVersion: null } });
    const t = text({
      hub: { url: HUB.url, keyLast4: "abcd", checkedAt: null, error: "The hub refused the management key.", accounts: [{ source: "hub:claude:a", tool: "claude", name: "Work" }, { source: "hub:codex:b", tool: "codex", name: "Home" }] },
      limits: { "hub:claude:a": read("rows"), "hub:codex:b": read("signed-out") } as unknown as AppSnapshot["limits"],
    });
    expect(t).toContain(`Connected to ${HUB.url} · key …abcd · 2 accounts.`);
    expect(t).toContain("Claude Code · Work: Read");
    expect(t).toContain("Codex · Home: Signed out");
    expect(t).toContain("The hub refused the management key.");
    expect(t).toContain("Replace…");
    expect(t).not.toContain("Check and connect");
  });
});

describe("hub accounts as limit sources", () => {
  it("map to their tool", () => {
    expect(sourceTool("hub:claude:claude-1")).toBe("claude");
    expect(sourceTool("hub:codex:id:with:colons")).toBe("codex");
    expect(sourceTool("hub:grok:xai-1")).toBe("grok");
    expect(sourceTool("hub:antigravity:a")).toBe("antigravity");
    expect(sourceTool("claude@/h/.claude-second")).toBe("claude");
    expect(sourceTool("kimi")).toBe("kimi");
  });

  it("show an email without its domain only in the chip; other names whole", () => {
    expect(chipName("Hub · me@example.com")).toBe("Hub · me");
    expect(chipName("Hub · @team")).toBe("Hub · @team");
    expect(chipName("Second")).toBe("Second");
    expect(chipName("Hub")).toBe("Hub");
  });

  it("draw after their tool's direct line, named Hub and the account; Antigravity has only hub lines", () => {
    const st = (source: LimitSourceId): ToolLimitStatus => ({ tool: sourceTool(source), source, lastGood: null, lastAttempt: null as LimitReading | null, checking: false, nextCheckAt: null, consecutiveFailures: 0 });
    const sources: LimitSourceId[] = ["claude", "codex", "muse", "grok", "kimi", "hub:claude:a", "hub:codex:b", "hub:antigravity:g"];
    const snap = {
      toolAccounts: signIns(), tools: Object.fromEntries(sources.map((s) => [sourceTool(s), { found: true }])),
      limits: Object.fromEntries(sources.map((s) => [s, st(s)])),
      hub: { url: HUB.url, keyLast4: "abcd", checkedAt: 1, error: null, accounts: [
        { source: "hub:claude:a", tool: "claude", name: "Work" },
        { source: "hub:codex:b", tool: "codex", name: "home@example.com" },
        { source: "hub:claude:gone", tool: "claude", name: "Not polled yet" },
        { source: "hub:antigravity:g", tool: "antigravity", name: "Lab" },
      ] },
    } as unknown as AppSnapshot;
    expect(limitLines(snap)).toEqual([
      { source: "claude", tool: "claude" },
      { source: "hub:claude:a", tool: "claude", account: "Hub · Work" },
      { source: "codex", tool: "codex" },
      { source: "hub:codex:b", tool: "codex", account: "Hub · home@example.com" },
      { source: "muse", tool: "muse" },
      { source: "grok", tool: "grok" },
      { source: "kimi", tool: "kimi" },
      { source: "hub:antigravity:g", tool: "antigravity", account: "Hub · Lab" },
    ]);
    expect(limitLines(snap, "codex").map((l) => l.source)).toEqual(["codex", "hub:codex:b"]);
    expect(limitLines({ ...snap, hub: { ...snap.hub, accounts: [] } }, "antigravity")).toEqual([]);
  });

  it("beside a hub line, leave out the tool's own line while its last check answered with nothing", () => {
    const st = (source: LimitSourceId, state: LimitState | null): ToolLimitStatus => ({ tool: sourceTool(source), source, lastGood: null, checking: false, nextCheckAt: null, consecutiveFailures: 0, lastAttempt: state && { tool: sourceTool(source), state, observedAt: 0, toolVersion: null } });
    const direct: [LimitSourceId, LimitState | null][] = [
      ["claude", { kind: "signed-out", detail: "x" }],
      ["claude@/h/.claude-second", { kind: "no-limits", detail: "x" }],
      ["codex", { kind: "not-found" }],
      ["muse", { kind: "no-limits", detail: "x" }],
      ["grok", { kind: "error", detail: "x" }],
      ["kimi", { kind: "rows", windows: [] }],
    ];
    const hubbed: LimitSourceId[] = ["hub:claude:a", "hub:codex:b", "hub:grok:c", "hub:kimi:d"];
    const snap = {
      toolAccounts: signIns(second("claude")),
      limits: Object.fromEntries([...direct.map(([s, state]) => [s, st(s, state)]), ...hubbed.map((s) => [s, st(s, null)])]),
      hub: { url: HUB.url, keyLast4: "abcd", checkedAt: 1, error: null, accounts: hubbed.map((source) => ({ source, tool: sourceTool(source), name: "H" })) },
    } as unknown as AppSnapshot;
    expect(limitLines(snap).map((l) => l.source)).toEqual(["hub:claude:a", "hub:codex:b", "muse", "grok", "hub:grok:c", "kimi", "hub:kimi:d"]);
    expect(limitLines({ ...snap, hub: { ...snap.hub, accounts: [] } }).map((l) => l.source)).toEqual(["claude", "claude@/h/.claude-second", "muse", "grok", "kimi"]);
  });
});

describe("the dashboard's Limits widget and Antigravity", () => {
  const AG: HubAccount = { source: "hub:antigravity:ag-1", tool: "antigravity", name: "Lab" };
  const st = (source: LimitSourceId): ToolLimitStatus => ({ tool: sourceTool(source), source, lastGood: null, lastAttempt: null, checking: false, nextCheckAt: null, consecutiveFailures: 0 });
  const widget = (tool: LimitToolId | null, accounts: HubAccount[], agy?: LimitReading, agyNow: LimitReading | undefined = agy) => {
    const e = newElement("limits", "7d", { tool });
    const sources: LimitSourceId[] = ["claude", "codex", "muse", "grok", "kimi", "antigravity", ...accounts.map((a) => a.source)];
    const snap = { toolAccounts: signIns(), limits: { ...Object.fromEntries(sources.map((s) => [s, st(s)])), ...(agy ? { antigravity: { ...st("antigravity"), lastGood: agy.state.kind === "rows" ? agy : null, lastAttempt: agyNow } } : {}) }, hub: { url: HUB.url, keyLast4: "abcd", checkedAt: 1, error: null, accounts }, settings: { folders: [], limitIntervalMin: 5, hiddenLimits: [] }, prices: { fetchedAt: "" }, history: { earliest: {}, complete: true } };
    const p = { d: { id: "d", name: "D", range: "7d", scope: emptyScope(), elements: [e], updatedAt: 0 }, snap, records: [], now: Date.now(), name: (_: string, k: string) => k, color: () => "#888", focus: false };
    const noop = () => {};
    return renderToStaticMarkup(createElement(Widget, { e, p: p as any, pick: noop, first: true, last: true, onChange: noop, onMove: noop, onRemove: noop })).replace(/&#x27;/g, "'");
  };
  const offered = (html: string) => html.includes('<option value="antigravity"');
  const NO_HUB = "Antigravity is not on this computer yet. The Limits page has the install links.";

  it("offers Antigravity only while the hub has an Antigravity account", () => {
    expect(offered(widget(null, []))).toBe(false);
    expect(offered(widget(null, [AG]))).toBe(true);
  });

  it("offers Antigravity and draws its rows once the agy CLI on this computer has answered with quota", () => {
    const agy: LimitReading = { tool: "antigravity", observedAt: Date.now(), toolVersion: "1.5.25", state: { kind: "rows", windows: [{ id: "ag:gemini-weekly", label: "Weekly, Gemini Models", usedPercent: 25, resetsAt: null, windowMins: 10080 }] } };
    expect(offered(widget(null, [], agy))).toBe(true);
    const html = widget("antigravity", [], agy);
    expect(html).not.toContain(NO_HUB);
    expect(html).toContain("Gemini Models");
  });

  it("offers Antigravity for any answer from agy but 'not installed', unless its limits were read here before", () => {
    const reading = (state: LimitState): LimitReading => ({ tool: "antigravity", observedAt: Date.now(), toolVersion: null, state });
    const quota = reading({ kind: "rows", windows: [{ id: "ag:gemini-weekly", label: "Weekly, Gemini Models", usedPercent: 25, resetsAt: null, windowMins: 10080 }] });
    expect(offered(widget(null, [], reading({ kind: "signed-out", detail: "x" })))).toBe(true);
    expect(offered(widget(null, [], quota, reading({ kind: "not-found" })))).toBe(true);
    expect(offered(widget(null, [], reading({ kind: "not-found" })))).toBe(false);
  });

  it("a widget set to a tool this computer lacks says so", () => {
    const html = widget("antigravity", []);
    expect(html).toContain(NO_HUB);
    expect(offered(html)).toBe(true);
    expect(widget("antigravity", [AG])).not.toContain(NO_HUB);
  });
});
