// Project folders that are Git worktrees, kept equal to a fresh lookup over the history while reads overlap.
import { describe, expect, it } from "vitest";
import type { UsageRecord } from "@shared/types";
import { ProjectRepos } from "../src/main/history/repos";

const rec = (project: string): UsageRecord => ({ ts: 1, tool: "claude", model: "m", project, input: 1, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: 1 });
const REPO_OF: Record<string, string> = { "/wt/a": "/repo", "/wt/new": "/repo" };
const fresh = (dirs: Iterable<string>) => Object.fromEntries([...dirs].filter((d) => REPO_OF[d]).map((d) => [d, REPO_OF[d]]));

describe("project repos", () => {
  it("drops an old repository when the next reply comes from a folder that is no longer a worktree", async () => {
    let linked = true;
    const repos = new ProjectRepos(async (dirs) => linked ? fresh(dirs) : {}, () => ["/wt/a"], () => {});
    await repos.update();
    expect(repos.repos).toEqual({ "/wt/a": "/repo" });
    linked = false;
    await repos.update({ added: [["k3", rec("/wt/a")]], changed: [], removed: [] });
    expect(repos.repos).toEqual({});
  });

  it("a full read's slow lookup cannot drop a repo that a newer live read found", async () => {
    let calls = 0;
    // The full read's lookup (the first) takes 50 ms; the live read's answers at once.
    const lookup = (dirs: string[]) => new Promise<Record<string, string>>((done) => setTimeout(() => done(fresh(dirs)), calls++ === 0 ? 50 : 0));
    const keyed = new Map([["k1", rec("/wt/a")]]), sent: Record<string, string>[] = [];
    const repos = new ProjectRepos(lookup, () => Array.from(keyed.values(), (r) => r.project!), (r) => sent.push(r));
    const full = repos.update();
    await new Promise((r) => setTimeout(r, 10));
    keyed.set("k2", rec("/wt/new"));
    const live = repos.update({ added: [["k2", rec("/wt/new")]], changed: [], removed: [] });
    await Promise.all([full, live]);
    expect(repos.repos).toEqual({ "/wt/a": "/repo", "/wt/new": "/repo" });
    expect(sent.at(-1)).toEqual(repos.repos);
  });

  it("a read that removes responses looks every project up again, one that changes them only theirs", async () => {
    const keyed = new Map([["k1", rec("/wt/a")], ["k2", rec("/wt/new")]]);
    const repos = new ProjectRepos(async (dirs) => fresh(dirs), () => Array.from(keyed.values(), (r) => r.project!), () => {});
    await repos.update();
    expect(repos.repos).toEqual({ "/wt/a": "/repo", "/wt/new": "/repo" });
    keyed.delete("k2");
    await repos.update({ added: [], changed: [], removed: ["k2"] });
    expect(repos.repos).toEqual(fresh(Array.from(keyed.values(), (r) => r.project!)));
    keyed.set("k1", rec("/wt/new"));
    await repos.update({ added: [], changed: [["k1", rec("/wt/new")]], removed: [] });
    expect(repos.repos, "a response's new project is looked up").toMatchObject({ "/wt/new": "/repo" });
  });
});
