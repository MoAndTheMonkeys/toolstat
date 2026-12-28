import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { worktreeRepos } from "../src/main/git-worktrees";

describe("git worktrees", () => {
  it("maps a real worktree to its repository and ignores look-alikes", async () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), "toolstat-wt-"))); // a Mac's temp folder is a link into /private, and git reports the real path
    const repo = join(root, "garden-planner");
    mkdirSync(repo);
    const git = (...a: string[]) => execFileSync("git", ["-C", repo, ...a], { stdio: "ignore", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
    git("init", "-q"); writeFileSync(join(repo, "f"), "x"); git("add", "f"); git("commit", "-qm", "x");
    const wt = join(repo, ".claude", "worktrees", "agent-1");
    git("worktree", "add", "-q", wt);
    const fake = join(root, "quiz-game", "worktrees", "ios-fix");
    mkdirSync(fake, { recursive: true });
    writeFileSync(join(fake, ".git"), "gitdir: /nowhere/.git/worktrees/ios-fix\n");
    const map = await worktreeRepos([repo, wt, fake, join(root, "gone")]);
    expect(map).toEqual({ [wt]: repo });
  });
});
