// What a person reads off the charts: every share, name and amount says what the records say.
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { flow, table } from "../src/shared/dashdata";
import type { ModelPrice, UsageRecord } from "../src/shared/types";
import { box } from "./sized";

vi.mock("react", async (real) => (await import("./sized")).sized(await real()));
(globalThis as any).window = { toolstat: {} };
const { FlowChart, TableChart } = await import("../src/renderer/src/dash/charts");

beforeEach(() => { process.env.TZ = "UTC"; box.w = 700; box.h = 250; });
const PRICE: ModelPrice = { input: 1e-6, output: 2e-6, cacheRead: 1e-7, cacheWrite: 1e-6, cacheWrite1h: 2e-6 };
const price = (m: string) => (m.startsWith("unpriced") ? null : PRICE);
const rec = (model: string, project: string | null, input: number): UsageRecord => ({ ts: 1, tool: "claude", model, project, input, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: 0 });
const look = { g: "project" as const, name: (_g: string, k: string) => k, color: () => "#888888", pick: () => {}, hide: false };
const html = (e: ReactElement) => renderToStaticMarkup(e).replaceAll("&lt;", "<");
/** The words of each SVG label of a class, without its hover title. */
const labels = (h: string, cls: string) => [...h.matchAll(new RegExp(`<text class="${cls}\\b.*?</text>`, "g"))].map((m) => m[0].replace(/<title>.*?<\/title>/, "").replace(/<\/?t[^>]*>/g, ""));
const flowOf = (recs: UsageRecord[], m: "total" | "cost" = "total") => html(createElement(FlowChart, { of: (limit: number) => flow(recs, m, price, limit), m, look }));

describe("small shares", () => {
  const recs = [rec("big", "/a", 1e6), rec("small", "/b", 3000), rec("speck", "/c", 100)];
  it("a project and a model that were used never show 0%, and one that is not alone never shows 100%", () => {
    expect(labels(flowOf(recs), "nlabel")).toEqual(["/a 99.7%", "/b 0.3%", "/c <0.1%", "big 99.7%", "small 0.3%", "speck <0.1%"]);
    const t = html(createElement(TableChart, { rows: table(recs, "project", price), g: "project", look }));
    expect([...t.matchAll(/num"> ([^<]*<?[\d.]+%)<\/span><\/td><\/tr>/g)].map((m) => m[1])).toEqual(["99.7%", "0.3%", "<0.1%"]);
  });
  it("a project alone has 100%", () => {
    expect(labels(flowOf([rec("m", "/a", 5)]), "nlabel")).toEqual(["/a 100%", "m 100%"]);
  });
});
