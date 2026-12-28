// Find the installed tools, their folders and their sign-ins, from the tool table. A desktop launch often has a
// minimal PATH, so the usual install folders are looked in too.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { compareVersions, LIMIT_TOOLS, TOOLS } from "@shared/tool-table";
import { folderKey, OFFERED_BEFORE_SEEN, TOOL_IDS, withKnownFolders, type DataFolder, type FolderCandidate, type LimitToolId, type ToolAccount, type ToolId, type ToolInfo } from "@shared/types";
import { childEnv, spawnJson } from "./limits/proc";

const win = process.platform === "win32", mac = process.platform === "darwin";
// Windows has no execute bit: a file with a runnable extension is enough.
const isExec = (p: string) => { try { const s = statSync(p); return s.isFile() && (win || (s.mode & 0o111) !== 0); } catch { return false; } };

export function run(cmd: string, args: string[], opts: { timeout: number; env?: NodeJS.ProcessEnv }): Promise<string | null> {
  const p = spawnJson(cmd, args, { cwd: process.cwd(), env: opts.env ?? process.env, name: basename(cmd) });
  return new Promise((resolve) => {
    let out = "", stopping = false;
    const stop = () => {
      if (stopping) return;
      stopping = true;
      clearTimeout(timer);
      void p.stop().then(() => resolve(null));
    };
    const timer = setTimeout(stop, opts.timeout);
    p.child.stdout!.on("data", (d: string) => { if (!stopping) { out += d; if (out.length > 1 << 20) stop(); } });
    p.child.once("close", (code) => { clearTimeout(timer); if (!stopping) resolve(code === 0 ? out : null); });
  });
}

/** Quote one argument for the Windows C runtime's command-line parser. */
export const winQuote = (a: string) => (/^[\w.:\\/=-]+$/.test(a) ? a : `"${a.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`);

/**
 * How to start a tool. npm installs Windows tools as `.cmd` shims, which Node can only start through
 * cmd.exe; the arguments are quoted for the shim's own parser. Everything else starts directly.
 */
export function launch(path: string, args: string[]): { cmd: string; args: string[]; verbatim: boolean } {
  if (!win || !/\.(cmd|bat)$/i.test(path)) return { cmd: path, args, verbatim: false };
  return { cmd: process.env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", `"${[path, ...args].map(winQuote).join(" ")}"`], verbatim: true };
}

/**
 * Test hook: the home folder of a run on made-up data. Nothing of this computer is looked at then: no history folder, no
 * variable that names one, and no installed tool, so no limit is asked, and no hub is contacted. Only stand-in tools in
 * the folder's own `bin` run.
 */
export const madeUpHome = (): string | null => (process.env.TOOLSTAT_MADE_UP_HOME ? resolve(process.env.TOOLSTAT_MADE_UP_HOME) : null);
export const home = () => madeUpHome() ?? homedir();
/** Test hook: Toolstat's own data folder, or null for the person's. A made-up run without one keeps its data in the made-up home, so it never opens the person's settings or hub key. */
export const testDataDir = (): string | null => process.env.TOOLSTAT_DATA_DIR || (madeUpHome() && join(madeUpHome()!, "toolstat-data"));
/** Where a path really is, its links followed; the part that does not exist yet is taken as written. null: a link that leads nowhere. */
const realPath = (p: string): string | null => {
  try { return realpathSync.native(p); } catch { /* not there, or a broken link */ }
  try { lstatSync(p); return null; } catch { /* not there */ }
  const up = dirname(p) === p ? p : realPath(dirname(p));
  return up && (up === p ? p : join(up, basename(p)));
};
/** Whether a run may look in a folder: a made-up run only inside its made-up home, wherever a link or ".." leads. */
export function mayLookIn(path: string): boolean {
  const made = madeUpHome();
  if (!made) return true;
  const from = realPath(made), to = realPath(resolve(path));
  if (!from || !to) return false;
  const rel = relative(from, to);
  return !isAbsolute(rel) && rel.split(/[\\/]/)[0] !== "..";
}
const envPath = (name: string): string | undefined => (madeUpHome() ? undefined : process.env[name]);

const key = (p: string) => (win ? p.toLowerCase() : p);
const uniq = (paths: string[]) => [...new Map(paths.map((p) => [key(p), p])).values()];
const readNames = (dir: string) => { try { return readdirSync(dir).sort(); } catch { return []; } };
const appData = () => envPath("APPDATA") || join(home(), "AppData", "Roaming");
const local = () => envPath("LOCALAPPDATA") || join(home(), "AppData", "Local");
const PLACES: Record<string, () => string> = {
  "~": home,
  "{local}": local,
  "{data}": () => envPath("XDG_DATA_HOME") || join(home(), ".local", "share"),
  "{config}": () => (win ? appData() : mac ? join(home(), "Library", "Application Support") : envPath("XDG_CONFIG_HOME") || join(home(), ".config")),
};
/** A variable's folder; a leading ~ is the home folder, as the tools themselves read it. */
const envDir = (name: string): string | null => { const v = envPath(name); return !v ? null : /^~(?=$|[\\/])/.test(v) ? join(home(), v.slice(1)) : v; };

/** The folders a table pattern stands for on this computer. One with a `*` lists only folders that exist. */
export function expand(pattern: string, homes: () => string[] = () => []): string[] {
  if (pattern.startsWith("mac:")) return mac ? expand(pattern.slice(4), homes) : [];
  const [head, ...rest] = pattern.split("/");
  const named = head.startsWith("$") ? envDir(head.slice(1)) : PLACES[head]?.() ?? (madeUpHome() ? null : `/${head}`);
  let at = head === "{home}" ? homes() : named ? [named] : [];
  for (const [i, part] of rest.entries()) at = part === "*" ? at.flatMap((d) => readNames(d).map((n) => join(d, n)).filter((p) => existsSync(join(p, ...rest.slice(i + 1).filter((x) => x !== "*"))))) : at.map((d) => join(d, part));
  return at;
}

const homePattern = (tool: ToolId, onWin = win) => { const h = TOOLS[tool].home; return typeof h === "string" ? h : h[onWin ? 0 : 1]; };
/** The folder a tool uses when its variable is not set: Main, however Toolstat itself was started. */
export const defaultHome = (tool: ToolId) => resolve(expand(homePattern(tool))[0]);
/** The names a tool's history folders have, such as "sessions". */
export const rootNames = (tool: ToolId): string[] => [...new Set(TOOLS[tool].history.flatMap((h) => (h === "{home}" ? [basename(homePattern(tool, true)), basename(homePattern(tool, false))] : h.includes("/") ? [basename(h)] : [])))];
const insideHome = (tool: ToolId) => TOOLS[tool].history.filter((h) => h.startsWith("{home}")).map((h) => h.slice("{home}/".length));

/** Every folder a tool keeps its own files in: the one its variable names, its default, then others beside the default, such as `~/.claude-second`, that hold history. */
function homesOf(tool: ToolId): string[] {
  const main = defaultHome(tool), named = TOOLS[tool].homeVar ? envDir(TOOLS[tool].homeVar) : null;
  const base = basename(main).toLowerCase();
  const beside = TOOLS[tool].homeVar ? readNames(dirname(main)).filter((n) => n.toLowerCase().startsWith(base) && /^[-_.]./.test(n.slice(base.length))).map((n) => join(dirname(main), n)).filter((d) => insideHome(tool).some((h) => existsSync(join(d, h)))) : [];
  return uniq([...(named ? [resolve(named)] : []), main, ...beside]);
}

export const historyDirs = (tool: ToolId): string[] => uniq(TOOLS[tool].history.flatMap((h) => expand(h, () => homesOf(tool))));

/** Every folder Toolstat knows to look in, for the first-run choice. */
export const folderCandidates = (): FolderCandidate[] => TOOL_IDS.flatMap((tool) => historyDirs(tool).map((path) => ({ path, kind: tool, exists: existsSync(path) })));

/** A history folder's own tool folder: its parent when it is the tool's `projects` or `sessions` folder. */
const homeOfFolder = (f: Pick<DataFolder, "kind" | "path">) => { const p = resolve(f.path); return insideHome(f.kind).includes(basename(p).toLowerCase()) ? dirname(p) : p; };

/** The history folders under a folder that a tool's own variable names, such as CODEX_HOME, when it is not the default. */
export function envFolders(exists: (p: string) => boolean = existsSync): DataFolder[] {
  return TOOL_IDS.flatMap((kind) => {
    const dir = TOOLS[kind].homeVar ? envDir(TOOLS[kind].homeVar) : null;
    if (!dir || key(resolve(dir)) === key(defaultHome(kind))) return [];
    return insideHome(kind).map((h) => join(resolve(dir), h)).filter(exists).map((path) => ({ path, kind, enabled: true }));
  });
}

/**
 * The folders with those `envFolders` added, ticked, so a person whose tool lives there sees their
 * account without a step. Added once: a folder in `seen` was offered before and is left alone. A tool whose every folder
 * is unticked, or that was left out on the first screen, was turned off, so its folder is added unticked.
 */
export function withEnvFolders(folders: DataFolder[], seen: string[], env: DataFolder[]): { folders: DataFolder[]; seen: string[] } {
  const known = new Set([...folders.map((f) => folderKey({ kind: f.kind, path: key(homeOfFolder(f)) })), ...seen.map((k) => { const i = k.indexOf("|"), kind = k.slice(0, i) as ToolId; return TOOLS[kind] ? folderKey({ kind, path: key(homeOfFolder({ kind, path: k.slice(i + 1) })) }) : k; })]);
  const fresh = env.filter((f) => !known.has(folderKey({ kind: f.kind, path: key(homeOfFolder(f)) })))
    .map((f) => { const own = folders.filter((x) => x.kind === f.kind); return { ...f, enabled: own.length ? own.some((x) => x.enabled) : !seen.includes(`${f.kind}|`) }; });
  return fresh.length ? { folders: [...folders, ...fresh], seen: [...seen, ...fresh.map(folderKey)] } : { folders, seen };
}

/**
 * The folders to read from this start and every folder offered so far: the saved folders, each folder a tool's variable
 * names once, and each known folder never offered. `seen` is null for a settings file from 0.5.92 or older, which had
 * offered its saved folders, the CLAUDE_CONFIG_DIR folders it listed in `addedFolders`, and every tool before Pi and Antigravity.
 */
export function foldersAtStart(saved: DataFolder[], seen: string[] | null, oldAdded: string[], candidates: FolderCandidate[], env: DataFolder[]): { folders: DataFolder[]; seen: string[] } {
  const own = withEnvFolders(saved, [...(seen ?? []), ...oldAdded.map((path) => folderKey({ kind: "claude", path }))], env);
  return withKnownFolders(own.folders, candidates, own.seen, seen ? [] : OFFERED_BEFORE_SEEN);
}

/** The tool's sign-in files with their last change, by name and date only: they are never opened. */
export const signInFiles = (tool: LimitToolId, dir: string): string[] => (TOOLS[tool].signIn ?? []).map((f) => { try { return `${f}:${statSync(join(dir, f)).mtimeMs}`; } catch { return f; } });

const GENERIC = /^(home|[0-9a-f]{8}-[0-9a-f-]{27}|codex-.*)$/i;
/** ".claude" -> "Main", ".claude-second" -> "Second", "work" -> "Work"; an app's own copy, ".../orca/codex-accounts/<id>/home", takes the app's name. */
export function accountName(tool: ToolId, dir: string): string {
  while (GENERIC.test(basename(dir)) && dirname(dir) !== dir) dir = dirname(dir);
  const base = basename(dir), own = basename(defaultHome(tool)).toLowerCase();
  if (base.toLowerCase() === own) return "Main";
  const rest = (base.toLowerCase().startsWith(own) ? base.slice(own.length) : base).replace(/^[-_. ]+/, "") || base;
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

/**
 * The sign-ins limits are read from: the one each tool's own command uses, whose source is the tool's plain name, then
 * every allowed history folder whose tool folder holds a sign-in. A default folder that does not exist is left out when
 * there is another. One folder is listed once. Claude Code's plain source stays its default folder: released builds saved
 * readings and hidden rows of the folder CLAUDE_CONFIG_DIR names under that folder's own id.
 */
export function toolAccounts(folders: DataFolder[], exists: (p: string) => boolean = existsSync): ToolAccount[] {
  // A short, case-proof id keeps saved readings and hidden-row keys stable however the path is spelled.
  const id = (dir: string) => createHash("sha256").update(key(dir)).digest("hex").slice(0, 12);
  return LIMIT_TOOLS.flatMap((tool) => {
    const { homeVar, signIn } = TOOLS[tool], main = defaultHome(tool), named = homeVar ? envDir(homeVar) : null;
    const own = named && tool !== "claude" && key(resolve(named)) !== key(main) ? resolve(named) : main, fromEnv = (dir: string) => (named && key(resolve(named)) === key(dir) ? { fromEnv: true as const } : {});
    const seen = new Set([key(own)]), out: ToolAccount[] = [{ source: tool, tool, dir: own, name: accountName(tool, own), ...(own === main ? {} : fromEnv(own)) }];
    for (const f of homeVar ? folders : []) {
      if (f.kind !== tool || !f.enabled) continue;
      const dir = homeOfFolder(f);
      if (seen.has(key(dir)) || !signIn?.some((s) => exists(join(dir, s)))) continue;
      seen.add(key(dir));
      const name = accountName(tool, dir), parent = basename(dirname(dir)), taken = (n: string) => out.some((a) => a.name === n);
      let full = taken(name) && !GENERIC.test(parent) ? `${name} (${parent || dirname(dir)})` : name;
      for (let n = 2; taken(full); n++) full = `${name} ${n}`;
      out.push({ source: `${tool}@${id(dir)}`, tool, dir, name: full, ...fromEnv(dir), ...(GENERIC.test(basename(dir)) ? { app: true as const } : {}) });
    }
    return out.length > 1 && own === main && !exists(main) ? out.slice(1) : out;
  });
}

/** Names to try for a command: on Windows each runnable extension in PATHEXT that Node can start. */
const candidates = (name: string) => (win ? [".exe", ".cmd", ".bat"].filter((e) => (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").toUpperCase().split(";").includes(e.toUpperCase())).map((e) => name + e) : [name]);

/** Where installers and version managers put commands: npm, pnpm, WinGet, Scoop, Volta, Bun, asdf, mise, nvm, fnm, Homebrew. */
const binDirs = () => (win
  ? ["~/.local/bin", "{config}/npm", "{local}/pnpm", "{local}/Microsoft/WinGet/Links", "~/scoop/shims", "{local}/Volta/bin", "~/.bun/bin", "$NVM_SYMLINK", "{config}/nvm/*", "{config}/fnm/node-versions/*/installation"]
  : ["~/.local/bin", "~/.npm-global/bin", "~/bin", "/usr/local/bin", "/usr/bin", "/opt/homebrew/bin", "/snap/bin", "~/.volta/bin", "~/.bun/bin", "~/.asdf/shims", "~/.local/share/mise/shims", "~/.local/share/pnpm", "mac:~/Library/pnpm",
    "$NVM_DIR/versions/node/*/bin", "~/.nvm/versions/node/*/bin", "{data}/fnm/node-versions/*/installation/bin", "mac:~/Library/Application Support/fnm/node-versions/*/installation/bin"]).flatMap((p) => expand(p));

/** Every copy of a tool on this computer, PATH's first; two names of one file are one copy. Only looks at file names: nothing is run. */
export const locate = (tool: ToolId): string[] => locateCommand(TOOLS[tool].command, TOOLS[tool].bins);
export function locateCommand(command: string, bins: string[] = []): string[] {
  const made = madeUpHome(), path = process.env[Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") ?? "PATH"] ?? "";
  const dirs = made ? [join(made, "bin")] : uniq([...path.split(delimiter).map((d) => win ? d.replace(/^"(.+)"$/, "$1") : d).filter(Boolean), ...bins.flatMap((p) => expand(p)), ...binDirs()]);
  const found = dirs.flatMap((dir) => candidates(command).map((n) => join(dir, n)).find(isExec) ?? []);
  return [...new Map(found.map((p) => { let real = p; try { real = realpathSync(p); } catch { /* the path itself */ } return [key(real), p] as const; }).reverse()).values()].reverse();
}

/** The tool as its files show it before Start, with no version: asking for one would run it. */
export const seenTool = (tool: ToolId): ToolInfo => { const path = locate(tool)[0] ?? null; return { tool, found: !!path, path, version: null }; };

/** Runs each copy for its version and picks the newest that answers; with none answering, PATH's first. */
export async function findTool(tool: ToolId): Promise<ToolInfo> {
  const copies = await Promise.all(locate(tool).slice(0, 8).map(async (path) => ({ path, version: (await run(path, ["--version"], { timeout: 15_000, env: childEnv(path, TOOLS[tool].quiet ?? {}) }))?.match(/\d+\.\d+\.\d+[\w.-]*/)?.[0] ?? null })));
  const best = copies.reduce<(typeof copies)[number] | null>((b, c) => (!b || (c.version && (!b.version || compareVersions(c.version, b.version) > 0)) ? c : b), null);
  return { tool, found: !!best, path: best?.path ?? null, version: best?.version ?? null };
}
