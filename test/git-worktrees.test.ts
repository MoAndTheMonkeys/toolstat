import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { worktreeRepos } from "../src/main/git-worktrees";

describe("git worktrees", () => {
  it("follows a worktree path reused by a different repository", async ({ onTestFinished }) => {
    const root = mkdtempSync(join(tmpdir(), "toolstat-wt-")), work = join(root, "work");
    onTestFinished(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
    mkdirSync(work);
    for (const name of ["books", "garden"]) {
      const repo = join(root, name), metadata = join(repo, ".git", "worktrees", "work");
      mkdirSync(metadata, { recursive: true });
      writeFileSync(join(work, ".git"), "gitdir: " + metadata + "\n");
      writeFileSync(join(metadata, "commondir"), "../..\n");
      expect(await worktreeRepos([work])).toEqual({ [work]: repo });
    }
  });

  it("maps a real worktree even if its folder was missing at first and ignores look-alikes", async ({ onTestFinished }) => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), "toolstat-wt-"))); // a Mac's temp folder is a link into /private, and git reports the real path
    onTestFinished(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
    const repo = join(root, "garden-planner");
    mkdirSync(repo);
    const git = (...a: string[]) => execFileSync("git", ["-C", repo, ...a], { stdio: "ignore", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
    git("init", "-q"); writeFileSync(join(repo, "f"), "x"); git("add", "f"); git("commit", "-qm", "x");
    const wt = join(repo, ".claude", "worktrees", "agent-1");
    expect(await worktreeRepos([wt])).toEqual({});
    git("worktree", "add", "-q", wt);
    const fake = join(root, "quiz-game", "worktrees", "ios-fix");
    mkdirSync(fake, { recursive: true });
    writeFileSync(join(fake, ".git"), "gitdir: /nowhere/.git/worktrees/ios-fix\n");
    const map = await worktreeRepos([repo, wt, fake, join(root, "gone")]);
    expect(map).toEqual({ [wt]: repo });
  });
});
