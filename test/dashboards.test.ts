import { describe, expect, it } from "vitest";
import { aboutOf, addDashboard, averages, cleanDashboards, defaultDashboard, FULL_MESSAGE, isFull, loadDashboards, newDashboard, newElement, STARTERS, type Dashboard } from "@shared/dashboards";

const onDisk = (n: number) => JSON.parse(JSON.stringify(Array.from({ length: n }, (_, i) => defaultDashboard(`Board ${i + 1}`, `b${i + 1}`))));

describe("New dashboard and Duplicate at the 50-board cap", () => {
  it("with 49 boards on disk, the board is added last and every kept board stays", () => {
    const saved = loadDashboards(onDisk(49)), d = defaultDashboard("Added");
    expect(isFull(saved)).toBe(false);
    expect(addDashboard(saved, d)?.map((b) => b.id)).toEqual([...saved.map((b) => b.id), d.id]);
  });
  it.each([50, 51])("with %i boards on disk, nothing is added", (n) => {
    const saved = loadDashboards(onDisk(n));
    expect(isFull(saved)).toBe(true);
    expect(addDashboard(saved, defaultDashboard("Added"))).toBeNull();
  });
  it("51 boards edited in by hand load as the first 50", () => {
    expect(loadDashboards(onDisk(51)).map((d) => d.id)).toEqual(onDisk(50).map((d: { id: string }) => d.id));
  });
  it("says why nothing was added", () => {
    expect(FULL_MESSAGE).toBe("You have 50 dashboards, the most Toolstat keeps. Delete one to add another.");
  });
});

describe("New with a starter", () => {
  const shape = (d: Dashboard) => d.elements.map(({ kind, w, h, x, y, range, group, measure, keepWidth }) => ({ kind, w, h, x, y, range, group, measure, keepWidth }));
  it("an empty board by default, or for a starter it does not know", () => {
    for (const from of [null, "gone"]) expect(newDashboard("Mine", from)).toMatchObject({ name: "Mine", elements: [], range: "7d" });
  });
  it.each(STARTERS.map((s) => [s.id, s] as const))("%s: the starter's charts under the typed name, kept as saved", (id, s) => {
    const d = newDashboard("My wall", id);
    expect(d.name).toBe("My wall");
    expect(shape(d)).toEqual(shape(s.make()));
    expect(shape(cleanDashboards(JSON.parse(JSON.stringify([d])))[0])).toEqual(shape(d));
  });
  it("two boards from one starter share no ids", () => {
    const a = newDashboard("A", "wide"), b = newDashboard("B", "wide");
    expect(a.id).not.toBe(b.id);
    expect(a.elements.map((e) => e.id).filter((i) => b.elements.some((e) => e.id === i))).toEqual([]);
  });
});

describe("Head to head's Share option", () => {
  const load = (e: object) => cleanDashboards([{ id: "d", name: "Mine", elements: [{ id: "e", kind: "duel", ...e }] }])[0].elements[0];
  it("a saved widget without it loads as the 7-day average; Daily is kept; anything else is the average", () => {
    expect(load({}).avg).toBe("week");
    expect(load({ avg: "day" }).avg).toBe("day");
    expect(load({ avg: "month" }).avg).toBe("week");
    expect(load({ avg: "day", range: "90d" })).toMatchObject({ kind: "duel", range: "90d", avg: "day" });
    expect(newElement("duel").avg, "a new widget averages").toBe("week");
  });
  it("averages and says so only on day ranges", () => {
    const e = newElement("duel", "90d");
    expect(averages(e, "90d")).toBe(true);
    expect(aboutOf(e, "90d")).toMatch(/ Averaged over 7 days\.$/);
    for (const r of ["24h", "today"] as const) { expect(averages(e, r)).toBe(false); expect(aboutOf(e, r)).not.toMatch(/Averaged/); }
    expect(averages({ ...e, avg: "day" }, "90d")).toBe(false);
    expect(averages(newElement("share", "90d"), "90d"), "only Head to head").toBe(false);
  });
});

describe("a saved board with charts that were cut", () => {
  const load = (...elements: object[]) => cleanDashboards([{ id: "d", name: "Mine", range: "7d", elements: elements.map((e, i) => ({ id: `e${i}`, w: 6, h: 2, x: (i % 2) * 6, y: Math.floor(i / 2) * 2, range: "30d", ...e })) }])[0].elements;
  it.each([
    ["ridges", "activity"], ["stream", "activity"], ["cumulative", "activity"], ["calendar", "activity"], ["bump", "share"], ["ring", "share"], ["hourarea", "heatmap"], ["treemap", "flow"],
    ["donut", "bars"], ["cache", "table"], ["perresp", "table"], ["swarm", "table"], ["histogram", "table"], ["box", "table"],
  ])("%s becomes %s in its place, keeping its size, range and selection", (kind, now) => {
    const pinned = { tools: ["muse"], models: [], projects: ["/p"] };
    expect(load({ kind: "kpis" }, { kind, w: 4, h: 3, x: 7, y: 1, pinned, hideNames: true })[1]).toMatchObject({ id: "e1", kind: now, w: 4, h: 3, x: 7, y: 1, range: "30d", pinned, hideNames: true });
  });
  it("keeps what the widget split by and measured, and the per-response charts stay by model", () => {
    expect(load({ kind: "ridges", group: "tool", measure: "cost" })[0]).toMatchObject({ kind: "activity", group: "tool", measure: "cost" });
    expect(load({ kind: "histogram", group: "tool" })[0]).toMatchObject({ kind: "table", group: "tool" });
    expect(load({ kind: "swarm" })[0]).toMatchObject({ kind: "table", group: "model" });
  });
  it.each([["bars", "bars"], ["ring", "bars"], ["area", "activity"], ["line", "activity"], ["table", "table"]])("a chart built by hand as %s becomes %s and keeps its name", (form, now) => {
    expect(load({ kind: "custom", form, group: "project", measure: "cost", title: "Client work" })[0]).toMatchObject({ kind: now, group: "project", title: "Client work" });
    expect(load({ kind: "custom", form: "toString" })[0]).toMatchObject({ kind: "bars" });
  });
  it("a second identical chart shows each line's share instead, and one that differs stays", () => {
    expect(load({ kind: "ridges" }, { kind: "activity" }).map((e) => e.kind), "the board's own Usage over time stays").toEqual(["share", "activity"]);
    expect(load({ kind: "ridges" }, { kind: "stream" }).map((e) => e.kind)).toEqual(["activity", "share"]);
    expect(load({ kind: "ridges" }, { kind: "activity", range: "7d" }).map((e) => e.kind)).toEqual(["activity", "activity"]);
    expect(load({ kind: "activity" }, { kind: "activity" }).map((e) => e.kind), "two the person made alike are theirs").toEqual(["activity", "activity"]);
  });
  it("reads the same once saved", () => {
    const once = load({ kind: "ridges" }, { kind: "stream" }, { kind: "swarm" }, { kind: "custom", form: "ring", title: "T" });
    expect(cleanDashboards(JSON.parse(JSON.stringify([{ id: "d", name: "Mine", range: "7d", elements: once }])))[0].elements).toEqual(once);
  });
});
