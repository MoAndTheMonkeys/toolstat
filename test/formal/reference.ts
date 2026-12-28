// A second, plain way to the merged history for the bounded check: every file parsed whole and every copy of every
// response merged in one pass, as Toolstat did before the store. It shares the line parsers and the folder rules with
// the app, and none of the store's folding, change tracking or SQL.
import { readFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import type { ToolId, UsageRecord } from "@shared/types";
import { type KeyedRecord, newCodexState, newCounters, newMuseState, type LineTool, parseLine, preferCopy } from "../../src/main/history/parse";
import { type FileEntry, museParent, normalizeProject, sessionProject, startFolder, startsOf } from "../../src/main/history/scan";

export type RawFile = Pick<FileEntry, "tool" | "codex" | "muse" | "project" | "gone"> & { records: KeyedRecord[] };

export function readWhole(tool: ToolId, path: string): RawFile {
  const f: RawFile = { tool, records: [], codex: tool === "codex" ? newCodexState() : undefined, muse: tool === "muse" ? newMuseState() : undefined, project: sessionProject(tool, path) };
  const c = newCounters(), session = basename(dirname(dirname(dirname(path))));
  for (const line of readFileSync(path, "utf8").split("\n").slice(0, -1)) f.records.push(...[parseLine(tool as LineTool, line, f, session, c) ?? []].flat());
  return f;
}

export function mergeWhole(files: Record<string, RawFile>): Map<string, UsageRecord> {
  const starts = startsOf(files as unknown as Record<string, FileEntry>), byKey = new Map<string, KeyedRecord>(), current = new Set<string>();
  for (const [path, f] of Object.entries(files).sort(([, a], [, b]) => Number(!!a.gone) - Number(!!b.gone))) {
    const parent = f.muse && !f.muse.workspace ? files[museParent(path)]?.muse?.workspace ?? null : null;
    for (let r of f.records) {
      if (f.codex?.hasUsageRecords && r.key.startsWith("codex-tc:")) continue;
      const turn = r.turnId ? f.codex?.turns[r.turnId] : undefined;
      r = { ...r, model: turn?.model ?? r.model, project: turn?.cwd ?? r.project ?? parent };
      r.project = normalizeProject(r.tool === "claude" || r.tool === "codex" ? startFolder(r.project, starts) : r.project);
      if (!f.gone) current.add(r.key);
      else if (current.has(r.key)) continue;
      const prev = byKey.get(r.key);
      byKey.set(r.key, !prev || (r.tool === "codex" && r.ts < prev.ts) ? r : r.tool === "claude" || r.tool === "pi" ? preferCopy(prev, r) : prev);
    }
  }
  return new Map(Array.from(byKey, ([k, { key: _k, turnId: _t, copied: _c, ...rest }]) => [k, rest]));
}
