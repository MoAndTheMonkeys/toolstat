// Short display names for recorded project folders. The full path stays the identity (the key).

const parts = (p: string) => p.replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean);

function baseName(p: string): string {
  const ps = parts(p);
  if (ps.length === 0) return p || "/";
  // A home folder itself: /home/<user> or /Users/<user>
  const rest = /^[A-Za-z]:$/.test(ps[0] ?? "") ? ps.slice(1) : ps; // a drive letter on Windows
  if (rest.length === 2 && (rest[0] === "home" || rest[0] === "Users")) return "~";
  // Folders under a "worktrees" folder are usually named by a generated id: show the folder above it too.
  // This is only a label; it does not claim the folder belongs to a repository.
  if (ps.length >= 3 && ps[ps.length - 3] === "worktrees") return `${ps[ps.length - 2]}/${ps[ps.length - 1]}`;
  return ps[ps.length - 1];
}

/** Repository of a Git worktree, verified from the worktree's own `.git` file by the main process. */
export type RepoOf = Readonly<Record<string, string>>;

/**
 * Build a namer for a set of paths: the last folder name; where names collide, parent folders are added
 * until every name in the collision is unique. A worktree is shown as "repo › worktree" only when `repoOf`
 * (Git metadata) says so; a folder merely named "worktrees" is never grouped.
 */
export function projectNamer(paths: Iterable<string | null>, repoOf: RepoOf = {}): (path: string) => string {
  const uniq = new Set<string>();
  for (const p of paths) if (p) uniq.add(p);
  for (const r of Object.values(repoOf)) uniq.add(r);
  const byBase = new Map<string, string[]>();
  for (const p of uniq) {
    const b = baseName(p);
    const list = byBase.get(b);
    if (list) list.push(p); else byBase.set(b, [p]);
  }
  const names = new Map<string, string>();
  for (const [b, list] of byBase) {
    if (list.length === 1) { names.set(list[0], b); continue; }
    const split = list.map(parts);
    const max = Math.max(...split.map((x) => x.length));
    let done = false;
    for (let k = 2; k <= max && !done; k++) {
      const cand = split.map((x) => x.slice(-k).join("/"));
      if (new Set(cand).size === cand.length) { list.forEach((p, i) => names.set(p, cand[i])); done = true; }
    }
    if (!done) list.forEach((p) => names.set(p, p)); // identical tails: the full path is the only unique name
  }
  const plain = (p: string) => names.get(p) ?? baseName(p);
  return (p) => {
    const repo = repoOf[p];
    return repo && repo !== p ? `${plain(repo)} › ${parts(p).slice(-1)[0]}` : plain(p);
  };
}

/** "toolstat" gives "To"; "paper-boat" gives "PB": two words give their initials. */
export const initials = (name: string) => {
  const words = name.replace(/^.*[›/\\]\s*/, "").split(/[\s\-_.]+/).filter(Boolean);
  return words.length > 1 ? (words[0][0] + words[1][0]).toUpperCase() : (name[0] ?? "?").toUpperCase() + (name[1] ?? "").toLowerCase();
};
