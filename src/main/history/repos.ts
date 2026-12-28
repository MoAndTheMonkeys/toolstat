// Which recorded project folders are Git worktrees of which repository, kept current as reads change the history.
import type { RecordChange } from "@shared/types";

type Lookup = (dirs: string[]) => Promise<Record<string, string>>;

/**
 * Lookups run one at a time, in the order of the reads that asked for them, so a full read's lookup never
 * overwrites a newer live read's. A live read that only adds responses looks up their projects; any other read
 * looks up every project again, so the map equals a fresh lookup once the lookups have finished.
 */
export class ProjectRepos {
  repos: Record<string, string> = {};
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly lookup: Lookup, private readonly all: () => string[], private readonly onChange: (repos: Record<string, string>) => void) {}

  update(change?: RecordChange): Promise<void> {
    const added = change && !change.removed.length ? [...new Set([...change.added, ...change.changed].map(([, r]) => r.project))].filter((p): p is string => !!p) : null;
    return (this.queue = this.queue.catch(() => {}).then(async () => {
      const found = await this.lookup(added ?? this.all());
      const next = added ? { ...this.repos, ...found } : found;
      if (added) for (const dir of added) if (!Object.hasOwn(found, dir)) delete next[dir];
      this.set(next);
    }));
  }

  private set(next: Record<string, string>) {
    if (JSON.stringify(next) !== JSON.stringify(this.repos)) { this.repos = next; this.onChange(next); }
  }
}
