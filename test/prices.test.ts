import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ARCHIVE, loadBundled, Prices } from "../src/main/prices";
import { JsonStore } from "../src/main/store";
import { priceLookup, costOf } from "../src/shared/pricing";
import { PICK_VERSION, pickPrices } from "../src/shared/prices-pick.mjs";
import type { PriceTable } from "../src/shared/types";

let dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "toolstat-pr-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs = []; });

const litellm = Object.fromEntries(
  Array.from({ length: 12 }, (_, i) => [`claude-m${i}`, { litellm_provider: "anthropic", mode: "chat", input_cost_per_token: 1e-6 * (i + 1), output_cost_per_token: 5e-6 }]),
);
litellm["bedrock/claude-m0"] = { litellm_provider: "bedrock", input_cost_per_token: 9 } as any;
litellm["xai/grok-9"] = { litellm_provider: "xai", mode: "chat", input_cost_per_token: 2e-6, output_cost_per_token: 6e-6 } as any;
litellm["moonshot/kimi-k9"] = { litellm_provider: "moonshot", mode: "chat", input_cost_per_token: 3e-6, output_cost_per_token: 1.5e-5 } as any;
litellm["azure_ai/grok-9"] = { litellm_provider: "azure_ai", mode: "chat", input_cost_per_token: 9, output_cost_per_token: 9 } as any;

function setup() {
  const d = tmp();
  const bundled = join(d, "bundled.json");
  writeFileSync(bundled, JSON.stringify({ fetchedAt: "2026-10-01", models: { "claude-m0": { input: 1e-6, output: 5e-6, cacheRead: null, cacheWrite: null, cacheWrite1h: null } } }));
  return { store: new JsonStore(join(d, "data")), bundled };
}
const okFetch = (async () => new Response(JSON.stringify(litellm))) as unknown as typeof fetch;
const offline = (async () => { throw new Error("getaddrinfo ENOTFOUND"); }) as unknown as typeof fetch;

describe("Prices", () => {
  it("starts from the dated bundled copy and keeps it with the reason when offline", async () => {
    const s = setup();
    const p = new Prices(s.store, s.bundled, offline);
    expect(p.table).toMatchObject({ source: "bundled", fetchedAt: "2026-10-01" });
    await p.refreshIfDue(Date.parse("2026-10-19T08:00:00Z"));
    expect(p.table).toMatchObject({ source: "bundled", fetchedAt: "2026-10-01", lastError: "couldn't reach the public price list (offline?)" });
  });

  it("says in plain words that a proxy or a missing network kept the list away", async () => {
    const s = setup();
    for (const why of ["net::ERR_INTERNET_DISCONNECTED", "net::ERR_PROXY_CONNECTION_FAILED", "net::ERR_CERT_AUTHORITY_INVALID"]) {
      const p = new Prices(s.store, s.bundled, (async () => { throw new Error(why); }) as unknown as typeof fetch);
      await p.refreshIfDue(Date.parse("2026-10-19T08:00:00Z"));
      expect(p.table.lastError).toBe("couldn't reach the public price list (offline?)");
    }
  });

  it("fetches again when the computer's clock was ahead at the last fetch", async () => {
    const s = setup(), now = Date.parse("2026-10-19T08:00:00Z");
    const ahead = new Prices(s.store, s.bundled, okFetch);
    await ahead.refreshIfDue(Date.parse("2031-01-01T00:00:00Z"));
    expect(await ahead.refreshIfDue(now), "in the same run, once the clock is right").toBe(true);
    expect(ahead.table.fetchedAt).toBe("2026-10-19");
    await s.store.write("prices.json", { ...ahead.table, fetchedAt: "2031-01-01", fetchedAtIso: "2031-01-01T00:00:00.000Z" });
    const later = new Prices(s.store, s.bundled, okFetch);
    expect(await later.refreshIfDue(now), "at a later start").toBe(true);
    expect(later.table.fetchedAt).toBe("2026-10-19");
  });

  it("refreshes from LiteLLM, keeps direct vendor entries only, saves, and waits a day before the next fetch", async () => {
    const s = setup();
    const now = Date.parse("2026-10-19T08:00:00Z");
    const p = new Prices(s.store, s.bundled, okFetch);
    await p.refreshIfDue(now);
    expect(p.table.source).toBe("live");
    expect(p.table.models["claude-m3"].input).toBeCloseTo(4e-6);
    expect(p.table.models["bedrock/claude-m0"]).toBeUndefined();
    expect(p.table.models["grok-9"]).toMatchObject({ input: 2e-6, output: 6e-6 });
    expect(p.table.models["kimi-k9"]).toMatchObject({ input: 3e-6 });
    expect(Object.keys(p.table.models).some((k) => k.includes("/"))).toBe(false);
    await new Promise((r) => setTimeout(r, 20));
    let fetched = 0;
    const counting = (async () => { fetched++; return new Response("{}"); }) as unknown as typeof fetch;
    const again = new Prices(s.store, s.bundled, counting);
    expect(again.table.source).toBe("saved");
    expect(await again.refreshIfDue(now + 3600e3)).toBe(false);
    expect(fetched).toBe(0);
  });

  it("sets aside a saved list picked by an older app, so new prices apply from the bundled copy and the next fetch", async () => {
    const s = setup();
    await s.store.write("prices.json", { fetchedAt: "2026-10-01", fetchedAtIso: "2026-10-01T00:16:00Z", source: "live", lastError: null, models: {} });
    let fetched = 0;
    const counting = (async () => { fetched++; return new Response(JSON.stringify(litellm)); }) as unknown as typeof fetch;
    const p = new Prices(s.store, s.bundled, counting);
    expect(p.table).toMatchObject({ source: "bundled", fetchedAt: "2026-10-01" });
    expect(p.table.models["claude-m0"]).toBeDefined();
    expect(await p.refreshIfDue(Date.parse("2026-10-01T01:00:00Z"))).toBe(true);
    expect(fetched).toBe(1);
    expect(new Prices(s.store, s.bundled, counting).table.source).toBe("saved");
  });

  it("looks up dated model names and treats a missing category price as unpriced", () => {
    const t: PriceTable = { fetchedAt: "x", source: "bundled", lastError: null, models: { "claude-x": { input: 1e-6, output: 1e-6, cacheRead: null, cacheWrite: 1e-6, cacheWrite1h: null } } };
    const look = priceLookup(t);
    expect(look("claude-x-20261001")).not.toBeNull();
    expect(look("nope")).toBeNull();
    const kimi = priceLookup({ ...t, models: { "kimi-k3": t.models["claude-x"] } });
    expect(kimi("kimi-code/k3")).not.toBeNull();
    expect(kimi("kimi-code/k3.1-pro")).toBeNull();
    const base = { ts: 0, tool: "claude" as const, model: "claude-x", project: null, input: 10, cacheWrite: 0, cacheWrite1h: 0, output: 10 };
    expect(costOf({ ...base, cacheRead: 0 }, look("claude-x"))).toBeCloseTo(2e-5);
    expect(costOf({ ...base, cacheRead: 5 }, look("claude-x"))).toBeNull();
  });
});

describe("Price archive", () => {
  const files = (s: { store: JsonStore }) => (existsSync(s.store.path(ARCHIVE)) ? readdirSync(s.store.path(ARCHIVE)).sort() : []);
  const fetchOf = (bump: number) => (async () => new Response(JSON.stringify({ ...litellm, "claude-m0": { ...litellm["claude-m0"], input_cost_per_token: 1e-6 * bump } }))) as unknown as typeof fetch;

  it("keeps each fetched list under its date, and skips a day whose prices did not change", async () => {
    const s = setup();
    const day = (d: number) => Date.parse(`2026-10-${10 + d}T08:00:00Z`);
    await new Prices(s.store, s.bundled, fetchOf(1)).refreshIfDue(day(0));
    await new Prices(s.store, s.bundled, fetchOf(1)).refreshIfDue(day(2));
    await new Prices(s.store, s.bundled, fetchOf(2)).refreshIfDue(day(4));
    await new Promise((r) => setTimeout(r, 20));
    expect(files(s)).toEqual(["2026-10-10.json", "2026-10-14.json"]);
    expect(s.store.read<any>(`${ARCHIVE}/2026-10-14.json`, null).models["claude-m0"].input).toBeCloseTo(2e-6);
  });

  it("keeps the list in use at start, so the day it was fetched is not lost", async () => {
    const s = setup();
    await new Prices(s.store, s.bundled, fetchOf(1)).refreshIfDue(Date.parse("2026-10-19T08:00:00Z"));
    rmSync(s.store.path(ARCHIVE), { recursive: true });
    new Prices(s.store, s.bundled, offline);
    await vi.waitFor(() => expect(files(s)).toEqual(["2026-10-19.json"]), { timeout: 10_000 });
  });

  it("keeps a change back to an older list after a failed save, and treats a reordered list as unchanged", async () => {
    const s = setup();
    const day = (d: number) => Date.parse(`2026-10-${10 + d}T08:00:00Z`);
    await new Prices(s.store, s.bundled, fetchOf(1)).refreshIfDue(day(0));
    const p = new Prices(s.store, s.bundled, fetchOf(2));
    const write = s.store.write.bind(s.store);
    s.store.write = ((name: string, v: unknown) => (name === "prices.json" ? Promise.reject(new Error("EPERM")) : write(name, v))) as typeof s.store.write;
    await p.refreshIfDue(day(2));
    s.store.write = write;
    await new Promise((r) => setTimeout(r, 20));
    await new Prices(s.store, s.bundled, fetchOf(1)).refreshIfDue(day(4));
    const reordered = (async () => new Response(JSON.stringify(Object.fromEntries(Object.entries({ ...litellm, "claude-m0": { ...litellm["claude-m0"], input_cost_per_token: 1e-6 } }).reverse())))) as unknown as typeof fetch;
    await new Prices(s.store, s.bundled, reordered).refreshIfDue(day(6));
    await new Promise((r) => setTimeout(r, 20));
    expect(files(s)).toEqual(["2026-10-10.json", "2026-10-12.json", "2026-10-14.json"]);
  });

  it("never keeps the bundled copy", async () => {
    const s = setup();
    await new Prices(s.store, s.bundled, offline).refreshIfDue(Date.parse("2026-10-19T08:00:00Z"));
    await new Promise((r) => setTimeout(r, 20));
    expect(files(s)).toEqual([]);
  });
});

describe("Missing bundled prices", () => {
  it("leave any saved list in use rather than pricing nothing", async () => {
    const s = setup();
    await s.store.write("prices.json", { fetchedAt: "2026-10-01", source: "live", lastError: null, models: { "claude-m0": { input: 1e-6, output: 5e-6, cacheRead: null, cacheWrite: null, cacheWrite1h: null } } });
    const p = new Prices(s.store, join(s.bundled, "..", "missing.json"), offline);
    expect(p.table).toMatchObject({ source: "saved", fetchedAt: "2026-10-01" });
    expect(p.table.models["claude-m0"]).toBeDefined();
  });
});

describe("Bundled prices", () => {
  it("were picked by the current picker", () => {
    expect(loadBundled(join(__dirname, "../resources/prices-bundled.json")).pick).toBe(PICK_VERSION);
  });
});

describe("JsonStore", () => {
  it("clears a dead run's temp files in the folders it writes into", () => {
    const d = tmp();
    mkdirSync(join(d, "sub"));
    writeFileSync(join(d, "sub", "2026-10-10.json.999999.tmp"), "{}");
    writeFileSync(join(d, "a.json.999999.tmp"), "{}");
    new JsonStore(d, undefined, ["sub"]);
    expect(existsSync(join(d, "sub", "2026-10-10.json.999999.tmp"))).toBe(false);
    expect(existsSync(join(d, "a.json.999999.tmp"))).toBe(false);
  });

  it("reports a failed write instead of claiming success", async () => {
    const d = tmp();
    writeFileSync(join(d, "blocker"), "a file where a folder is needed");
    const store = new JsonStore(join(d, "blocker", "data"));
    await expect(store.write("views.json", [])).rejects.toThrow();
    // A later write to a good store still works.
    const ok = new JsonStore(join(d, "ok"));
    await expect(ok.write("views.json", [1])).resolves.toBeUndefined();
  });

  it("prices a long prompt at the vendor's higher tier, and leaves a long Grok turn unpriced", () => {
    const models = pickPrices({
      "gpt-x": { litellm_provider: "openai", mode: "chat", input_cost_per_token: 1e-6, output_cost_per_token: 2e-6, cache_read_input_token_cost: 1e-7,
        input_cost_per_token_above_272k_tokens: 2e-6, output_cost_per_token_above_272k_tokens: 4e-6, cache_read_input_token_cost_above_272k_tokens: 2e-7,
        input_cost_per_token_above_272k_tokens_priority: 9 },
      "xai/grok-x": { litellm_provider: "xai", mode: "chat", input_cost_per_token: 2e-6, output_cost_per_token: 6e-6, cache_read_input_token_cost: 5e-7,
        input_cost_per_token_above_200k_tokens: 4e-6, output_cost_per_token_above_200k_tokens: 1.2e-5, cache_read_input_token_cost_above_200k_tokens: 1e-6 },
    });
    expect(models["gpt-x"].above).toEqual({ at: 272000, input: 2e-6, output: 4e-6, cacheRead: 2e-7, cacheWrite: null, cacheWrite1h: null });
    const rec = (tool: "codex" | "grok", input: number, cacheRead: number) => ({ ts: 0, tool, model: "m", project: null, input, cacheRead, cacheWrite: null, cacheWrite1h: 0, output: 100 });
    expect(costOf(rec("codex", 1000, 100_000), models["gpt-x"])).toBeCloseTo(1000 * 1e-6 + 100_000 * 1e-7 + 100 * 2e-6);
    expect(costOf(rec("codex", 1000, 300_000), models["gpt-x"])).toBeCloseTo(1000 * 2e-6 + 300_000 * 2e-7 + 100 * 4e-6);
    expect(costOf(rec("grok", 1000, 100_000), models["grok-x"])).not.toBeNull();
    expect(costOf(rec("grok", 1000, 300_000), models["grok-x"])).toBeNull();
    expect(costOf(rec("codex", 2000, 270_000), models["gpt-x"])).toBeCloseTo(2000 * 1e-6 + 270_000 * 1e-7 + 100 * 2e-6); // OpenAI: above the size only
    expect(models["grok-x"].above?.atSizeUnknown).toBe(true);
    const claude = pickPrices({ "claude-x": { litellm_provider: "anthropic", mode: "chat", input_cost_per_token: 1e-6, output_cost_per_token: 5e-6, cache_creation_input_token_cost: 1.25e-6,
      cache_creation_input_token_cost_above_1hr: 2e-6, input_cost_per_token_above_100k_tokens: 2e-6, output_cost_per_token_above_100k_tokens: 1e-5,
      cache_creation_input_token_cost_above_100k_tokens: 2.5e-6, cache_creation_input_token_cost_above_1hr_above_100k_tokens: 4e-6 } })["claude-x"];
    const long1h = { ts: 0, tool: "claude" as const, model: "m", project: null, input: 100_000, cacheRead: 0, cacheWrite: 1, cacheWrite1h: 1, output: 100 };
    expect(costOf(long1h, claude)).toBeCloseTo(100_000 * 2e-6 + 1 * 4e-6 + 100 * 1e-5);
  });

  it("keeps the Anthropic or OpenAI price when xAI or Moonshot list the same name, whatever the order", () => {
    const openai = { litellm_provider: "openai", mode: "chat", input_cost_per_token: 1e-6, output_cost_per_token: 1e-6 };
    const xai = { litellm_provider: "xai", mode: "chat", input_cost_per_token: 9e-6, output_cost_per_token: 9e-6 };
    expect(pickPrices({ "xai/same": xai, same: openai }).same.input).toBe(1e-6);
    expect(pickPrices({ same: openai, "xai/same": xai }).same.input).toBe(1e-6);
  });
});
