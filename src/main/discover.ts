// Find history folders anywhere under a folder the person picks: each file is recognised by its first lines,
// never by its name alone, and grouped under the folder Toolstat should read.
import { open, readdir, stat } from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";
import { TOOLS } from "@shared/tool-table";
import type { DiscoverReply, FolderKind, FoundFolder } from "@shared/types";
import { rootNames } from "./tools";

/** Folders that never hold a tool's history and are slow to walk. Compared lower-cased. */
const SKIP = new Set([
  "node_modules", ".git", ".hg", ".svn", "$recycle.bin", "system volume information", "windows", "program files", "program files (x86)",
  "programdata", "recovery", "cache", "code cache", "gpucache", "shadercache", "dawngraphitecache", "dawnwebgpucache", "__pycache__",
  ".venv", "venv", "site-packages", ".pnpm-store", ".npm", ".cargo", ".rustup", ".gradle", ".nuget", "worktrees", ".worktrees", "dist", "out",
  "temp", "tmp", ".tmp", "packages", "microsoft", "google", "mozilla", "npm-cache", "pip", "yarn", ".m2", "conda", "anaconda3", "miniconda3", "go",
]);

const HEAD_BYTES = 256 * 1024;
const TOKENS = /"(input|output|prompt|completion|cached)_?[tT]okens"|"usage"\s*:/;
/** Two of agy's tables, as their schema on a database's first page declares them. */
const AGY_TABLES = [/CREATE TABLE [`"[]?trajectory_metadata_blob[`"\]]? ?\(/, /CREATE TABLE [`"[]?gen_metadata[`"\]]? ?\(/];

/**
 * What a history file holds, from its name and first bytes: a tool Toolstat reads, "unknown" for token
 * records it cannot read, or null for anything else (prompt logs, sessions with no model reply yet).
 */
export function kindOf(name: string, head: string): FolderKind | "unknown" | null {
  if (TOOLS.antigravity.file.test(name)) return head.startsWith("SQLite format 3\0") && AGY_TABLES.every((t) => t.test(head)) ? "antigravity" : null;
  if (!name.endsWith(".jsonl")) return null;
  if (name === "updates.jsonl" && head.includes("_x.ai/session/update")) return "grok";
  if (name === "wire.jsonl" && (head.includes('"usage.record"') || head.includes('"profile.bind"'))) return "kimi";
  if (name === "session.jsonl" && head.includes('"payload_type"') && head.includes("runtime.session")) return "muse";
  if (/^\uFEFF?\s*\{\s*"type"\s*:\s*"session"\s*,\s*("version"\s*:\s*\d+\s*,\s*)?"id"\s*:/.test(head)) return "pi";
  if (/^rollout-.*\.jsonl$/.test(name) && (head.includes('"session_meta"') || head.includes('"token_count"'))) return "codex";
  // Claude Code marks every session line with these two keys, so a session whose first reply lies past a pasted
  // image still counts; a usage line is the fallback for files that lack them.
  if (head.includes('"isSidechain"') && head.includes('"sessionId"')) return "claude";
  if (/"type"\s*:\s*"assistant"/.test(head) && head.includes('"usage"') && head.includes('"requestId"')) return "claude";
  return TOKENS.test(head) ? "unknown" : null;
}

/** Pi can read any JSONL name. Only its own timestamped names can skip recognition in a shared folder. */
const sameTool = (kind: FolderKind, name: string): boolean => kind === "pi" ? /^\d{4}-\d\d-\d\dT[\d-]+Z_.*\.jsonl$/.test(name) : TOOLS[kind].file.test(name);

const ROOT_NAME = (kind: FolderKind | "unknown"): string[] => (kind === "unknown" ? ["sessions", "projects"] : rootNames(kind));

/** The folder to read for a history file: its nearest ancestor with the tool's usual name, else its own folder. */
export function historyRoot(file: string, kind: FolderKind | "unknown", stopAt: string): string {
  const names = ROOT_NAME(kind);
  for (let d = dirname(file), i = 0; i < 6 && d.length >= stopAt.length; d = dirname(d), i++) {
    if (names.includes(basename(d).toLowerCase())) return d;
    if (dirname(d) === d) break;
  }
  return dirname(file);
}

/**
 * A file's first 256 KB; of a database only its first page, which holds the schema and no table's rows. The page size is
 * header bytes 16-17, 1 meaning 65536. A database whose tables are still only in its write-ahead log shows none yet.
 */
async function head(path: string, db: boolean): Promise<string> {
  const fh = await open(path, "r");
  try {
    let size = HEAD_BYTES;
    if (db) {
      const header = Buffer.alloc(18);
      if ((await fh.read(header, 0, 18, 0)).bytesRead < 18) return "";
      size = header.readUInt16BE(16) === 1 ? 65536 : header.readUInt16BE(16);
    }
    const buf = Buffer.alloc(size);
    const { bytesRead } = await fh.read(buf, 0, size, 0);
    return buf.toString(db ? "latin1" : "utf8", 0, bytesRead);
  } finally { await fh.close(); }
}

export interface DiscoverProgress { folders: number; found: number }

/**
 * Walk `root` breadth first, so the shallow homes tools keep their history in are reached before deep app data,
 * and list each history folder found, newest first. Stops after `maxFolders` folders or `maxMs`,
 * then says it is incomplete. Links and junctions are not followed.
 */
export async function discover(root: string, opts: { signal?: AbortSignal; onProgress?: (p: DiscoverProgress) => void; maxFolders?: number; maxMs?: number } = {}): Promise<DiscoverReply> {
  const maxFolders = opts.maxFolders ?? 200_000, deadline = Date.now() + (opts.maxMs ?? 120_000);
  const found = new Map<string, FoundFolder>();
  // A file counts toward a folder already found for a tool when its name is one that tool writes, without reading it
  // again; any other file is recognised on its own, so one folder can hold several tools.
  const under = (p: string, name: string) => {
    for (const f of found.values()) if (f.kind && p.startsWith(f.path + sep) && sameTool(f.kind, name)) return f;
    return undefined;
  };
  const queue = [root];
  let folders = 0, complete = true;
  for (let next = 0; next < queue.length; next++) {
    if (opts.signal?.aborted || folders >= maxFolders || Date.now() > deadline) { complete = false; break; }
    const dir = queue[next];
    folders++;
    if (folders % 500 === 0) opts.onProgress?.({ folders, found: found.size });
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) { if (!SKIP.has(e.name.toLowerCase())) queue.push(p); continue; }
      if (!e.isFile() || !(e.name.endsWith(".jsonl") || TOOLS.antigravity.file.test(e.name))) continue;
      let known = under(p, e.name);
      if (!known) {
        let kind: FolderKind | "unknown" | null = null;
        try { kind = kindOf(e.name, await head(p, TOOLS.antigravity.file.test(e.name))); } catch { /* unreadable: skipped */ }
        if (!kind) continue;
        const at = historyRoot(p, kind, root), id = `${kind}|${at}`;
        known = found.get(id) ?? { path: at, kind: kind === "unknown" ? null : kind, files: 0, newest: 0 };
        found.set(id, known);
      }
      known.files++;
      try { known.newest = Math.max(known.newest, (await stat(p)).mtimeMs); } catch { /* vanished */ }
    }
  }
  opts.onProgress?.({ folders, found: found.size });
  return { root, found: [...found.values()].sort((a, b) => b.newest - a.newest), folders, complete };
}
