// Whether each tool's history still reads in a format this reader knows. Judged on each tool's newest files, so a
// change in a new tool version shows at once and old files that read fine before never dilute it.
import type { FormatChange, ReadHealth, ToolId } from "@shared/types";
import type { FileEntry } from "./scan";

/** Skipped lines beyond this share of one of the newest files mean the format changed. */
export const SKIP_SHARE = 0.05;
/** A file of fewer lines than this, or a tool's newest files with fewer, say nothing either way. */
export const MIN_LINES = 20;
/** The newest files are read back until they hold this many lines. */
export const WINDOW_LINES = 500;

export function readHealth(cache: { files: Record<string, FileEntry> }): Partial<Record<ToolId, ReadHealth>> {
  const byTool = new Map<ToolId, [string, FileEntry][]>();
  for (const [path, e] of Object.entries(cache.files)) {
    if (e.gone || (e.lines == null && !e.dbError)) continue;
    const list = byTool.get(e.tool) ?? [];
    list.push([path, e]);
    byTool.set(e.tool, list);
  }
  const out: Partial<Record<ToolId, ReadHealth>> = {};
  for (const [tool, files] of byTool) {
    files.sort(([pa, a], [pb, b]) => b.mtimeMs - a.mtimeMs || (pa < pb ? -1 : pa > pb ? 1 : 0));
    const h: ReadHealth = { lines: 0, skipped: 0, unknown: Object.create(null), dbError: null, version: null, changed: null };
    let worst: FormatChange | null = null;
    for (const [, e] of files) {
      // A failed database counts like a file's lines: only among the newest, so one old conversation of a tool that
      // keeps hundreds cannot mark the tool unreadable for good.
      if (h.lines >= WINDOW_LINES) continue;
      if (e.dbError) h.dbError ??= e.dbError;
      if (e.lines == null) continue;
      // Each file on its own: a new version's first session beside a long older one is not averaged away.
      if (e.lines >= MIN_LINES && e.skipped / e.lines > SKIP_SHARE) worst ??= { kind: "skipped", skipped: e.skipped, lines: e.lines };
      h.lines += e.lines;
      h.skipped += e.skipped;
      h.version ??= e.version ?? null;
      for (const [k, n] of Object.entries(e.unknown ?? {})) h.unknown[k] = (h.unknown[k] ?? 0) + n;
    }
    h.changed = verdict(h, worst);
    out[tool] = h;
  }
  return out;
}

function verdict(h: ReadHealth, skipped: FormatChange | null): FormatChange | null {
  if (h.dbError) return h.dbError;
  if (h.lines < MIN_LINES) return null;
  const types = Object.keys(h.unknown);
  if (types.length) return { kind: "unknown", types: types.sort() };
  return skipped;
}
