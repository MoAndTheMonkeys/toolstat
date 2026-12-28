// Grok and Kimi Code tokens from their session files. Line shapes follow Grok 1.0 and Kimi Code 2.3 files;
// every value is made up.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { newCounters, parseGrokLine, parseKimiLine } from "../src/main/history/parse";
import { HistoryDb } from "../src/main/history/db";
import { scan } from "../src/main/history/scan";
import { sourcesFor } from "../src/main/history/service";
import { discover } from "../src/main/discover";
import { costOf, priceLookup } from "../src/shared/pricing";
import type { PriceTable } from "../src/shared/types";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "toolstat-gk-")); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const usage = (input: number, output: number, cached: number) => ({ inputTokens: input, outputTokens: output, totalTokens: input + output, cachedReadTokens: cached, cacheCreationTokens: 0, reasoningTokens: 9, modelCalls: 3, costUsdTicks: 340000000 });
const grokTurn = (event: string, ms: number, models: Record<string, ReturnType<typeof usage>>) => {
  const all = Object.values(models).reduce((a, u) => ({ ...a, inputTokens: a.inputTokens + u.inputTokens, outputTokens: a.outputTokens + u.outputTokens }), usage(0, 0, 0));
  return JSON.stringify({ timestamp: Math.floor(ms / 1000), method: "_x.ai/session/update", params: { sessionId: "s1", update: { sessionUpdate: "turn_completed", prompt_id: "p", stop_reason: "end_turn", usage: { ...all, modelUsage: models } }, _meta: { eventId: event, agentTimestampMs: ms } } });
};
const kimiUse = (ms: number, input: number, output: number, read: number, scope = "turn", model = "kimi-code/k3") =>
  JSON.stringify({ type: "usage.record", agentId: "main", model, usage: { inputOther: input, output, inputCacheRead: read, inputCacheCreation: 0 }, usageScope: scope, time: ms });

describe("Grok history lines", () => {
  it("one record per model of a turn, with the cached part split out of input", () => {
    const c = newCounters();
    const rs = parseGrokLine(grokTurn("s1-157", 1792000060000, { "grok-4.7-build": usage(95000, 700, 62000), "grok-4.7-build-fast": usage(1000, 10, 0) }), "F:\\", c);
    expect(rs).toEqual([
      expect.objectContaining({ key: "grok:s1-157:grok-4.7-build", ts: 1792000060000, tool: "grok", model: "grok-4.7-build", project: "F:\\", input: 33000, cacheRead: 62000, cacheWrite: 0, output: 700 }),
      expect.objectContaining({ key: "grok:s1-157:grok-4.7-build-fast", input: 1000, cacheRead: 0, output: 10 }),
    ]);
    expect(rs[0].input + rs[0].cacheRead! + rs[0].cacheWrite! + rs[0].output).toBe(95000 + 700);
  });

  it("skips a time that overflows when converted to milliseconds", () => {
    const d = JSON.parse(grokTurn("s1-3", 1000, { m: usage(2, 1, 0) }));
    delete d.params._meta.agentTimestampMs;
    d.timestamp = 10 ** 15;
    expect(parseGrokLine(JSON.stringify(d), null, newCounters())).toEqual([]);
  });

  it("other updates are not usage, and a turn without models counts as incomplete", () => {
    const c = newCounters();
    expect(parseGrokLine(JSON.stringify({ params: { update: { sessionUpdate: "agent_message_chunk" } } }), null, c)).toEqual([]);
    expect(parseGrokLine(grokTurn("s1-2", 1, {}), null, c)).toEqual([]);
    expect(c.incomplete).toBe(1);
  });
});

describe("Kimi Code history lines", () => {
  it("reads a turn record and skips the session sum", () => {
    const c = newCounters();
    expect(parseKimiLine(kimiUse(1790000010000, 5200, 71, 19000), "session_a", "C:\\Users\\me", c)).toMatchObject({ key: "kimi:session_a:main:1790000010000", tool: "kimi", model: "kimi-code/k3", project: "C:\\Users\\me", input: 5200, cacheRead: 19000, cacheWrite: 0, output: 71 });
    expect(parseKimiLine(kimiUse(1790000011000, 250000, 2600, 19000, "session"), "session_a", null, c)).toBeNull();
  });

  it("a model reached through the CLIProxy hub is the same model, priced and grouped as Kimi Code's own", () => {
    const c = newCounters();
    const own = parseKimiLine(kimiUse(1, 100, 10, 50, "turn", "kimi-code/k3.1-pro"), "s", null, c)!;
    const viaHub = parseKimiLine(kimiUse(2, 100, 10, 50, "turn", "hub/kimi-k3.1-pro"), "s", null, c)!;
    expect(viaHub.model).toBe(own.model);
    const table: PriceTable = { fetchedAt: "2026-11-06", source: "live", lastError: null, models: { "kimi-k3.1-pro": { input: 2e-6, output: 8e-6, cacheRead: 5e-7, cacheWrite: null, cacheWrite1h: null } } };
    const price = priceLookup(table);
    expect(costOf(viaHub, price(viaHub.model))).toBe(costOf(own, price(own.model)));
    expect(costOf(viaHub, price(viaHub.model))).not.toBeNull();
    expect(parseKimiLine(kimiUse(3, 1, 1, 0, "turn", "hub/kimi-for-coding"), "s", null, c)!.model).toBe("hub/kimi-for-coding");
  });
});

describe("Grok and Kimi folders", () => {
  it("leaves Kimi state outside the allowed folder alone", async () => {
    const session = tmp(), agent = join(session, "agents", "main");
    mkdirSync(agent, { recursive: true });
    writeFileSync(join(session, "state.json"), JSON.stringify({ cwd: "/outside" }));
    writeFileSync(join(agent, "wire.jsonl"), kimiUse(1000, 2, 3, 4) + "\n");
    const db = new HistoryDb();
    await scan(sourcesFor([{ path: agent, kind: "kimi", enabled: true }]), db);
    expect([...db.merged().values()]).toMatchObject([{ project: null }]);
    const first = new HistoryDb();
    await scan(sourcesFor([{ path: session, kind: "kimi", enabled: true }]), first);
    expect(first.change().added[0][1].project).toBe("/outside");
    await scan(sourcesFor([{ path: agent, kind: "kimi", enabled: true }]), first);
    expect(first.change().changed.map(([, r]) => r.project)).toEqual([null]);
    first.close();
    db.close();
  });

  it("finds the Kimi project once its state finishes writing, even without a new reply", async () => {
    const session = tmp(), agent = join(session, "agents", "main"), state = join(session, "state.json");
    mkdirSync(agent, { recursive: true });
    writeFileSync(state, '{"cwd":');
    writeFileSync(join(agent, "wire.jsonl"), kimiUse(1000, 2, 3, 4) + "\n");
    const db = new HistoryDb(), sources = sourcesFor([{ path: session, kind: "kimi", enabled: true }]);
    await scan(sources, db);
    expect(db.change().added[0][1].project).toBeNull();
    writeFileSync(state, JSON.stringify({ cwd: "/work/garden" }));
    await scan(sources, db);
    expect(db.change().changed.map(([, r]) => r.project)).toEqual(["/work/garden"]);
    db.close();
  });

  it("a scan files each session under its working folder and counts each response once", async () => {
    const grok = join(tmp(), "sessions"), kimi = join(tmp(), "sessions");
    const gs = join(grok, encodeURIComponent("F:\\Code\\app"), "01a1");
    mkdirSync(gs, { recursive: true });
    writeFileSync(join(gs, "updates.jsonl"), [grokTurn("01a1-5", 1792000060000, { "grok-4.7": usage(100, 5, 40) }), grokTurn("01a1-9", 1792000070000, { "grok-4.7": usage(200, 6, 80) })].join("\n") + "\n");
    const ks = join(kimi, "wd_app_1", "session_x");
    mkdirSync(join(ks, "agents", "main"), { recursive: true });
    mkdirSync(join(ks, "agents", "agent-0"), { recursive: true });
    writeFileSync(join(ks, "state.json"), JSON.stringify({ id: "session_x", cwd: "F:\\Code\\app" }));
    writeFileSync(join(ks, "agents", "main", "wire.jsonl"), [kimiUse(1790000010000, 10, 1, 5), kimiUse(1790000020000, 20, 2, 5), kimiUse(1790000030000, 30, 3, 10, "session")].join("\n") + "\n");
    writeFileSync(join(ks, "agents", "agent-0", "wire.jsonl"), JSON.stringify({ type: "usage.record", agentId: "agent-0", model: "kimi-code/k3", usage: { inputOther: 7, output: 1, inputCacheRead: 0, inputCacheCreation: 0 }, usageScope: "turn", time: 1790000010000 }) + "\n");
    const { cache } = await scan(sourcesFor([{ path: grok, kind: "grok", enabled: true }, { path: kimi, kind: "kimi", enabled: true }]), new HistoryDb());
    const recs = [...cache.merged().values()];
    expect(recs.filter((r) => r.tool === "grok").map((r) => [r.project, r.input, r.cacheRead])).toEqual(expect.arrayContaining([["F:\\Code\\app", 60, 40], ["F:\\Code\\app", 120, 80]]));
    expect(recs.filter((r) => r.tool === "kimi").map((r) => [r.project, r.input]).sort()).toEqual([["F:\\Code\\app", 10], ["F:\\Code\\app", 20], ["F:\\Code\\app", 7]]);
    expect((await discover(grok)).found.map((f) => [f.path, f.kind])).toEqual([[grok, "grok"]]);
    expect((await discover(kimi)).found.map((f) => [f.path, f.kind])).toEqual([[kimi, "kimi"]]);
  });
});
