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

/** Each path's last `from` folders, or as many more as tell them all apart; the full path where nothing shorter does. */
function tails(list: string[], from: number): string[] {
  const split = list.map(parts), max = Math.max(...split.map((x) => x.length));
  for (let k = from; k <= max; k++) {
    const cand = split.map((x) => x.slice(-k).join("/"));
    if (new Set(cand).size === cand.length) return cand;
  }
  return list;
}

function groupBy(paths: Iterable<string>, of: (p: string) => string): string[][] {
  const by = new Map<string, string[]>();
  for (const p of paths) { const k = of(p), list = by.get(k); if (list) list.push(p); else by.set(k, [p]); }
  return [...by.values()];
}

/**
 * Build a namer for a set of paths: the last folder name; where names collide, parent folders are added
 * until every name in the collision is unique. A worktree is shown as "repo › worktree" only when `repoOf`
 * (Git metadata) says so; a folder merely named "worktrees" is never grouped.
 */
export function projectNamer(paths: Iterable<string | null>, repoOf: RepoOf = {}): (path: string) => string {
  const uniq = new Set<string>();
  for (const p of paths) if (p) uniq.add(p);
  for (const r of Object.values(repoOf)) uniq.add(r);
  const names = new Map<string, string>(), trees = new Map<string, string>();
  for (const list of groupBy(uniq, baseName)) {
    const short = list.length === 1 ? [baseName(list[0])] : tails(list, 2);
    list.forEach((p, i) => names.set(p, short[i]));
  }
  const last = (p: string) => parts(p).slice(-1)[0];
  for (const list of groupBy(Object.keys(repoOf), (p) => `${repoOf[p]}\0${last(p)}`)) tails(list, 1).forEach((t, i) => trees.set(list[i], t));
  const plain = (p: string) => names.get(p) ?? baseName(p);
  return (p) => {
    const repo = repoOf[p];
    return repo && repo !== p ? `${plain(repo)} › ${trees.get(p)}` : plain(p);
  };
}

/** Chinese, Japanese, Korean and emoji: about twice as wide as a Latin letter. */
export const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff00-\uff60]|\p{Extended_Pictographic}/u;

/** "toolstat" gives "To"; "paper-boat" gives "PB": two words give their initials. A tile holds one wide letter. */
export const initials = (name: string) => {
  const words = name.replace(/^.*[›/\\]\s*/, "").split(/[\s\-_.]+/).filter(Boolean), [first = "?", second = ""] = name;
  if (WIDE.test([...(words[0] ?? "")][0] ?? "")) return [...words[0]][0];
  return words.length > 1 ? words.slice(0, 2).map(([c]) => c).join("").toUpperCase() : first.toUpperCase() + second.toLowerCase();
};
