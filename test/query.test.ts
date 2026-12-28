import { beforeAll, describe, expect, it } from "vitest";
import { period } from "../src/shared/query";
import { projectNamer } from "../src/shared/projects";

// A zone with no daylight saving (UTC+9). Expected values below are worked by hand.
beforeAll(() => { process.env.TZ = "Asia/Tokyo"; });

const L = (s: string) => Date.parse(s + "+09:00"); // local time
const NOW = L("2026-10-19T05:12:00");

describe("periods", () => {
  it("7 days daily: seven local days, today partial", () => {
    const P = period("7d", "day", NOW);
    expect(P.buckets).toHaveLength(7);
    expect(P.start).toBe(L("2026-10-13T00:00:00"));
    expect(P.buckets[6]).toMatchObject({ t: L("2026-10-19T00:00:00"), partial: true, current: true });
    expect(P.buckets[5].partial).toBe(false);
    // Previous period: the same length immediately before.
    expect(P.prevEnd).toBe(P.start);
    expect(P.start - P.prevStart).toBe(NOW + 1 - P.start);
  });
  it("30 days weekly: weeks start Monday; the first is cut by the range", () => {
    const P = period("30d", "week", NOW);
    expect(P.start).toBe(L("2026-09-20T00:00:00")); // a Sunday
    expect(P.buckets[0]).toMatchObject({ t: L("2026-09-20T00:00:00"), partial: true });
    expect(P.buckets[1].t).toBe(L("2026-09-21T00:00:00"));
    expect(P.buckets.at(-1)).toMatchObject({ t: L("2026-10-19T00:00:00"), partial: true });
  });
  it("24 hours hourly: 24 buckets ending with the current hour", () => {
    const P = period("24h", "hour", NOW);
    expect(P.buckets).toHaveLength(24);
    expect(P.buckets[0].t).toBe(L("2026-10-18T06:00:00"));
  });
  it("calendar days stay whole across a daylight-saving change", () => {
    const prev = process.env.TZ;
    process.env.TZ = "America/New_York";
    try {
      const now = Date.parse("2026-11-03T12:00:00-05:00"); // DST ended 1 Nov
      const P = period("7d", "day", now);
      expect(P.buckets).toHaveLength(7);
      for (const b of P.buckets) expect(new Date(b.t).getHours()).toBe(0);
    } finally {
      process.env.TZ = prev;
    }
  });
  it.each([["America/Santiago", "2026-09-06"], ["Africa/Cairo", "2026-04-24"], ["Asia/Beirut", "2026-03-29"]])("in %s, where the clock skips midnight on %s, every later day still starts at midnight", (zone, skipped) => {
    const prev = process.env.TZ;
    process.env.TZ = zone;
    try {
      const [y, m, d] = skipped.split("-").map(Number), at = (day: number, h: number) => new Date(y, m - 1, day, h).getTime();
      const month = period("30d", "day", at(d + 10, 12));
      expect(month.buckets).toHaveLength(30);
      for (const b of month.buckets) expect(new Date(b.t).getHours(), new Date(b.t).toString()).toBe(new Date(b.t).getDate() === d && new Date(b.t).getMonth() === m - 1 ? 1 : 0);
      // On the day itself, the week and the month still reach back to their own first midnight.
      const week = new Date(period("week", "day", at(d, 15)).start), first = new Date(period("month", "day", at(d, 15)).start);
      expect([week.getDay(), week.getHours()]).toEqual([1, 0]);
      expect([first.getDate(), first.getHours()]).toEqual([1, 0]);
    } finally {
      process.env.TZ = prev;
    }
  });
  it("hours stay whole through the repeated daylight-saving hour", () => {
    const prev = process.env.TZ;
    process.env.TZ = "America/New_York";
    try {
      const now = Date.parse("2026-11-01T01:30:00-05:00"); // the second 01:30
      const P = period("24h", "hour", now);
      expect(P.buckets).toHaveLength(24);
      expect(P.buckets.at(-1)!.t).toBe(Date.parse("2026-11-01T01:00:00-05:00"));
    } finally {
      process.env.TZ = prev;
    }
  });
});

describe("project names", () => {
  it("uses the last folder, adds the parent where names collide, keeps worktree repos", () => {
    const n = projectNamer(["/home/u/a/app", "/home/u/b/app", "/home/u/site", "/home/u", "/home/u/worktrees/paper-boat/topic-1"]);
    expect(n("/home/u/a/app")).toBe("a/app");
    expect(n("/home/u/b/app")).toBe("b/app");
    expect(n("/home/u/site")).toBe("site");
    expect(n("/home/u")).toBe("~");
    expect(n("/home/u/worktrees/paper-boat/topic-1")).toBe("paper-boat/topic-1");
  });
  it("adds as many parents as needed to make colliding names unique", () => {
    const n = projectNamer(["/x/a/web/app", "/x/b/web/app", "/y/app"]);
    expect(n("/x/a/web/app")).toBe("a/web/app");
    expect(n("/x/b/web/app")).toBe("b/web/app");
    expect(n("/y/app")).toBe("y/app");
  });
  it("tells apart the worktrees of one repository that all end in the repository's own name", () => {
    // Codex keeps each worktree as worktrees/<id>/<repository>.
    const w = (id: string) => `/h/.codex/worktrees/${id}/paper-boat`, other = "/r/paper-boat/.claude/worktrees/agent-1", repo = "/r/paper-boat";
    const n = projectNamer([repo, w("1a2b"), w("3c4d"), other], { [w("1a2b")]: repo, [w("3c4d")]: repo, [other]: repo });
    expect([repo, w("1a2b"), w("3c4d"), other].map(n)).toEqual(["paper-boat", "paper-boat › 1a2b/paper-boat", "paper-boat › 3c4d/paper-boat", "paper-boat › agent-1"]);
  });
  it("groups a worktree under its repository only when Git metadata says so", () => {
    const repoOf = { "/r/garden-planner/.claude/worktrees/agent-1": "/r/garden-planner" };
    const n = projectNamer(["/r/garden-planner", "/r/garden-planner/.claude/worktrees/agent-1", "/r/quiz-game/worktrees/ios-fix"], repoOf);
    expect(n("/r/garden-planner/.claude/worktrees/agent-1")).toBe("garden-planner › agent-1");
    // A folder named "worktrees" without Git metadata is not grouped.
    expect(n("/r/quiz-game/worktrees/ios-fix")).toBe("ios-fix");
  });
});