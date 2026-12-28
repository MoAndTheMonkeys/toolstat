import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { grokRoutedVia, normalizeGrokBilling, readGrokLimits } from "../src/main/limits/grok";
import { normalizeKimiUsage, readKimiLimits } from "../src/main/limits/kimi";
import type { LimitState } from "../src/shared/types";

const fake = (name: string) => join(resolve(__dirname, "fakes"), process.platform === "win32" ? `${name}.cmd` : name);
let dirs: string[] = [];
afterEach(async () => { for (const d of dirs) await rm(d, { recursive: true, force: true, maxRetries: 5 }); dirs = []; delete process.env.FAKE_MODE; delete process.env.FAKE_LOG; });

function withFake(mode: string) {
  const d = mkdtempSync(join(tmpdir(), "toolstat-lim-"));
  dirs.push(d);
  process.env.FAKE_MODE = mode;
  process.env.FAKE_LOG = join(d, "log.txt");
  return { cwd: d, lines: (prefix: string) => readFileSync(join(d, "log.txt"), "utf8").split("\n").filter((l) => l.startsWith(prefix)).map((l) => l.slice(prefix.length)) };
}
const rows = (s: LimitState) => (s.kind === "rows" ? s.windows.map((w) => [w.label, Math.round(w.usedPercent! * 100) / 100, w.resetsAt]) : s.kind);

describe("Kimi Code limits (fake kimi web)", () => {
  it("does not follow a redirect away from Kimi's usage page", async () => {
    const f = withFake("redirect");
    const result = await readKimiLimits(fake("kimi"), f.cwd, 10_000);
    expect(f.lines("REQ ")).toEqual(["GET /api/v1/oauth/usage auth-ok"]);
    expect(result.state.kind).toBe("error");
  });
  it("reports a missing Kimi command without waiting for the server timeout", async () => {
    const f = withFake("rows");
    const r = await readKimiLimits(join(f.cwd, "no-kimi-here"), f.cwd, 1500);
    expect(r.state).toMatchObject({ kind: "error", detail: expect.stringContaining("ENOENT") });
  });
  it("reads the two windows over one authorised request to the CLI's own server", async () => {
    const f = withFake("rows");
    const r = await readKimiLimits(fake("kimi"), f.cwd, 10_000);
    expect(rows(r.state)).toEqual([["Session (5 hours)", 12.34, Date.parse("2026-10-26T17:00:00Z")], ["Weekly", 50, Date.parse("2026-10-31T10:00:00Z")]]);
    expect(r.version).toBe("2.3.2");
    expect(f.lines("REQ ")).toEqual(["GET /api/v1/oauth/usage auth-ok"]);
    expect(JSON.parse(f.lines("ARGS ")[0]).slice(0, 3)).toEqual(["web", "--no-open", "--port"]);
  });
  it("waits for the whole token when the banner arrives in pieces", async () => {
    const f = withFake("split");
    expect((await readKimiLimits(fake("kimi"), f.cwd, 10_000)).state.kind).toBe("rows");
    expect(f.lines("REQ ")).toEqual(["GET /api/v1/oauth/usage auth-ok"]);
  });
  it("a refused request reads as signed out", async () => {
    const f = withFake("signed-out");
    expect((await readKimiLimits(fake("kimi"), f.cwd, 10_000)).state.kind).toBe("signed-out");
  });
  it("a CLI that quits before its server starts is a plain-sentence error", async () => {
    const f = withFake("exit");
    expect((await readKimiLimits(fake("kimi"), f.cwd, 10_000)).state).toEqual({ kind: "error", detail: "Kimi Code exited with status 4 before starting its local server." });
  });
  it("only numeric windows are drawn, and a reply that is not ok has no limits", () => {
    expect(rows(normalizeKimiUsage({ data: { kind: "ok", quota: { usages: { limit5h: { usedRatio: null }, limitMonthCode: { usedRatio: 0.1, resetAt: "bad" } } } } }))).toEqual([["Monthly, code", 10, null]]);
    expect(normalizeKimiUsage({ data: { kind: "no_subscription" } })).toEqual({ kind: "no-limits", detail: "Kimi Code reported no plan usage (no_subscription)." });
    expect(normalizeKimiUsage(null).kind).toBe("unrecognised");
  });
});

describe("Grok limits (fake grok agent stdio)", () => {
  it("sends only initialize, the subscription check and billing, and maps the weekly allowance", async () => {
    const f = withFake("rows");
    const r = await readGrokLimits(fake("grok"), f.cwd, "0.5.0", 10_000);
    expect(f.lines("METHOD ")).toEqual(["initialize", "_x.ai/auth/check_subscription", "_x.ai/billing"]);
    expect(JSON.parse(f.lines("ARGS ")[0])).toEqual(["agent", "--no-leader", "stdio"]);
    expect(rows(r.state)).toEqual([["Weekly", 70, Date.parse("2026-10-27T18:00:00.123Z")]]);
    expect(r.version).toBe("1.0.70");
  });
  it("an unauthenticated Grok is signed out and billing is never asked", async () => {
    const f = withFake("signed-out");
    expect((await readGrokLimits(fake("grok"), f.cwd, "0.5.0", 10_000, undefined, join(f.cwd, "none.toml"))).state.kind).toBe("signed-out");
    expect(f.lines("METHOD ")).not.toContain("_x.ai/billing");
  });
  it("an unauthenticated Grok whose config sends its calls to a hub has no limits here, not a lost sign-in", async () => {
    const f = withFake("signed-out");
    const config = join(f.cwd, "config.toml");
    writeFileSync(config, ["[ui]", "yolo = false", "", "[endpoints]", 'models_base_url = "https://proxy.example.com:8317/v1"', "", '[model."grok-4.7"]', 'api_key = "x"'].join("\n"));
    expect((await readGrokLimits(fake("grok"), f.cwd, "0.5.0", 10_000, undefined, f.cwd)).state).toEqual({ kind: "no-limits", detail: "Grok here runs through proxy.example.com:8317, with no sign-in of its own, so there are no limits to read on this computer." });
    expect(f.lines("METHOD ")).not.toContain("_x.ai/billing");
  });
  it("finds the hub only under [endpoints]", () => {
    expect(grokRoutedVia("[endpoints] # usage\nmodels_base_url = 'https://proxy.example/v1'")).toBe("proxy.example");
    expect(grokRoutedVia('[endpoints]\n[other] # unrelated\nmodels_base_url = "http://wrong.example/v1"')).toBeNull();
    expect(grokRoutedVia('[endpoints]\r\nmodels_base_url = "http://127.0.0.1:8317/v1"\r\n')).toBe("127.0.0.1:8317");
    expect(grokRoutedVia('[other]\nmodels_base_url = "http://h/v1"\n')).toBeNull();
    expect(grokRoutedVia('[endpoints]\nmodels_list_url = "http://127.0.0.1:9/models"\n')).toBeNull();
    expect(grokRoutedVia('[endpoints]\nmodels_base_url = "not a url"\n')).toBeNull();
  });
  it("a billing error is reported as one", async () => {
    const f = withFake("error");
    expect((await readGrokLimits(fake("grok"), f.cwd, "0.5.0", 10_000)).state).toEqual({ kind: "error", detail: "Grok limits unavailable: billing unavailable" });
  });
  it("a failed Grok sign-in check cannot turn into a successful billing check", async () => {
    const f = withFake("auth-error");
    expect((await readGrokLimits(fake("grok"), f.cwd, "0.5.0", 10_000)).state.kind).toBe("error");
    expect(f.lines("METHOD ")).not.toContain("_x.ai/billing");
  });
  it("a period without a percentage reads as under 1%, with no percent drawn, not as no limits", () => {
    const s = normalizeGrokBilling({ subscription_tier: "SuperGrok", config: { currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY", start: "2026-10-27T18:00:00.123Z", end: "2026-11-03T18:00:00.123Z" }, onDemandCap: { val: 0 }, onDemandUsed: { val: 0 }, prepaidBalance: { val: 0 }, isUnifiedBillingUser: true } });
    expect(s.kind).toBe("rows");
    if (s.kind !== "rows") return;
    expect(s.windows).toHaveLength(1);
    expect(s.windows[0]).toMatchObject({ id: "grok:period", label: "Weekly", usedPercent: null, resetsAt: Date.parse("2026-11-03T18:00:00.123Z"), windowMins: 10080 });
    expect(s.windows[0].note).toBe("Under 1% so far");
  });
  it("an unreadable percentage is not mistaken for under 1% usage", () => {
    const s = normalizeGrokBilling({ config: { creditUsagePercent: "80%", currentPeriod: { end: "2026-12-01T08:00:00Z" } } });
    expect(s.kind).toBe("unrecognised");
  });
  it("an on-demand cap adds its own row; a reply without a config is unrecognised", () => {
    expect(rows(normalizeGrokBilling({ config: { creditUsagePercent: 10, currentPeriod: { type: "X" }, onDemandCap: { val: 2000 }, onDemandUsed: { val: 500 } } }))).toEqual([["Usage allowance", 10, null], ["On-demand", 25, null]]);
    expect(normalizeGrokBilling({}).kind).toBe("unrecognised");
  });
});
