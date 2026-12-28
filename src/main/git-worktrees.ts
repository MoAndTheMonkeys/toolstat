// Which recorded project folders are Git worktrees of which repository. Verified only from Git's own
// metadata: a worktree's `.git` is a file "gitdir: <repo>/.git/worktrees/<name>", and that folder's
// `commondir` leads back to the repository. Folder names alone never decide it.
import { promises as fsp } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

const cache = new Map<string, string | null>();

export async function repoOfWorktree(dir: string): Promise<string | null> {
  if (cache.has(dir)) return cache.get(dir)!;
  let repo: string | null = null;
  try {
    const st = await fsp.lstat(join(dir, ".git"));
    if (st.isFile()) {
      const m = /^gitdir:\s*(.+)\s*$/m.exec(await fsp.readFile(join(dir, ".git"), "utf8"));
      if (m) {
        const gitdir = isAbsolute(m[1]) ? m[1] : resolve(dir, m[1]);
        const common = (await fsp.readFile(join(gitdir, "commondir"), "utf8").catch(() => "")).trim();
        const commonDir = common ? resolve(gitdir, common) : null;
        // The common dir is the repository's .git folder; its parent is the repository.
        if (commonDir && /[\\/]\.git$/.test(commonDir) && (await fsp.stat(commonDir).then((s) => s.isDirectory(), () => false))) repo = dirname(commonDir);
      }
    }
  } catch { /* not a worktree, or the folder is gone */ }
  cache.set(dir, repo);
  return repo;
}

/** Map of worktree folder -> repository for the given folders (only verified worktrees appear). */
export async function worktreeRepos(dirs: Iterable<string>): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const d of new Set(dirs)) {
    const r = await repoOfWorktree(d);
    if (r && r !== d) out[d] = r;
  }
  return out;
}
