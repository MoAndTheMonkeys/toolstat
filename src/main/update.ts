// Toolstat updates itself: it finds a newer release, and once the person presses Update it downloads this computer's
// installer, checks it against the sums the release key signed, installs it and opens again.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, rmSync, statSync } from "node:fs";
import { chmod, copyFile, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { compareVersions } from "@shared/tool-table";
import { NO_UPDATE, type UpdateState } from "@shared/types";
import { macTarget } from "./former-name";
import { RELEASE_KEY, REPO, SIGNATURE, signedSums, SUMS, updateFile, type InstallKind } from "./release";
import { launch } from "./tools";

const FEED = `https://api.github.com/repos/${REPO}/releases/latest`;
const CHECK_TIMEOUT_MS = 15_000;
/** A download may take as long as the line needs, but not stand still for longer than this. */
const STALL_MS = 60_000;

interface Asset { name: string; size: number; url: string }
export interface Release { version: string; note: string; page: string; asset: Asset; sums: string; signature: string }

/** How this copy was installed; null when it cannot replace itself. */
export function installKind(platform: string, exe: string, env: { APPIMAGE?: string; APPDIR?: string }, exists = existsSync): InstallKind | null {
  if (platform === "win32") return exists(join(dirname(exe), "Uninstall Toolstat.exe")) ? "windows" : null;
  // macOS runs a copy opened from a download from a read-only place; only one in a real folder can be replaced.
  if (platform === "darwin") return /\.app\/Contents\/MacOS\/[^/]+$/.test(exe) && !exe.includes("/AppTranslocation/") && !exe.startsWith("/Volumes/") ? "mac" : null;
  if (platform !== "linux") return null;
  if (exe.startsWith("/opt/Toolstat/")) return "deb";
  // Started from a terminal inside another AppImage program, this app inherits that program's variables.
  return env.APPIMAGE && env.APPDIR && exe.startsWith(`${env.APPDIR}/`) ? "appimage" : null;
}

/** The release GitHub answered with, when it is newer than `current` and holds this computer's file and the signed sums. */
export function newerRelease(reply: unknown, current: string, kind: InstallKind): Release | null {
  const r = reply as { tag_name?: unknown; body?: unknown; html_url?: unknown; assets?: unknown } | null;
  const version = /^v(\d+\.\d+\.\d+)$/.exec(String(r?.tag_name))?.[1];
  if (!version || compareVersions(version, current) <= 0 || !Array.isArray(r?.assets)) return null;
  const asset = (name: string) => (r.assets as Record<string, unknown>[]).find((x) => x?.name === name && typeof x.browser_download_url === "string");
  const name = updateFile(kind, version), a = asset(name), sums = asset(SUMS), signature = asset(SIGNATURE);
  if (!a || typeof a.size !== "number" || !sums || !signature) return null;
  const note = String(r.body ?? "").split(/\r?\n/).map((l) => l.replace(/^[-*]\s+/, "").trim()).find((l) => l && !l.startsWith("#")) ?? "";
  return { version, note: note.slice(0, 200), page: String(r.html_url ?? ""), asset: { name, size: a.size, url: String(a.browser_download_url) }, sums: String(sums.browser_download_url), signature: String(signature.browser_download_url) };
}

export async function sha256(file: string): Promise<string> {
  const h = createHash("sha256");
  for await (const b of createReadStream(file)) h.update(b as Buffer);
  return h.digest("hex");
}

/**
 * Waits for Toolstat to end, puts the new app where the old one is, and opens it. If the new one cannot be put
 * there, the old one is put back and opened.
 */
export const macSwap = `#!/bin/sh
pid="$1"; new="$2"; app="$3"; old="$4"; open="$5"; to="$6"
n=0; while kill -0 "$pid" 2>/dev/null && [ $n -lt 150 ]; do sleep 0.2; n=$((n+1)); done
if mv "$app" "$old"; then mv "$new" "$to" || { rm -rf "$to"; to="$app"; mv "$old" "$app"; }; else to="$app"; fi
"$open" "$to"
[ ! -e "$to" ] || rm -rf "$old" "$new"
`;

const started = (cmd: string, args: string[]) => new Promise<void>((resolve, reject) => {
  const p = spawn(cmd, args, { detached: true, stdio: "ignore" });
  p.once("error", reject).once("spawn", () => { p.unref(); resolve(); });
});
/**
 * Opens an AppImage once process `pid` has ended. Electron's own relaunch waits in a process that runs from the
 * AppImage's mount, and ends with it before it has opened anything.
 */
export const openAfterExit = (pid: number, appImage: string, args: string[]) =>
  started("/bin/sh", ["-c", 'n=0; while kill -0 "$1" 2>/dev/null && [ $n -lt 150 ]; do sleep 0.2; n=$((n+1)); done; shift; exec "$@"', "sh", String(pid), appImage, ...args]);
const ended = (cmd: string, args: string[]) => new Promise<number>((resolve, reject) => {
  const l = launch(cmd, args), p = spawn(l.cmd, l.args, { stdio: "ignore", windowsHide: true, windowsVerbatimArguments: l.verbatim });
  p.once("error", reject).once("close", (code) => resolve(code ?? 1));
});
/** The answer, or null when nothing is there. */
async function get(web: typeof fetch, url: string): Promise<Response | null> {
  const res = await web(url, { signal: AbortSignal.timeout(CHECK_TIMEOUT_MS), headers: url.includes("api.github.com") ? { accept: "application/vnd.github+json" } : {} });
  if (res.ok) return res;
  if (res.status === 404) return null;
  throw new Error(`GitHub answered ${res.status}`);
}

export interface UpdaterOptions {
  current: string;
  kind: InstallKind | null;
  exe: string;
  appImage?: string;
  /** Holds the download; emptied when the app starts. */
  dir: string;
  /** Test hook: another address for the releases, which the release key must have signed all the same. */
  feed?: string;
  /** The way to the network; Node's own when absent. */
  fetch?: typeof fetch;
  /** For tests, which cannot sign with the release key or wait a minute. */
  key?: string;
  stallMs?: number;
  /** The version the last run was installing, kept across the restart. */
  pending: { read(): string | null; write(version: string | null): Promise<unknown> };
  onChange(state: UpdateState): void;
  /** Ends this app; `relaunch` opens it again first where the installer does not. */
  quit(relaunch: boolean): void;
  log(level: "info" | "warn", event: string, data: Record<string, unknown>): void;
}

export class Updater {
  state: UpdateState = { ...NO_UPDATE };
  private release: (Release & { sum: string }) | null = null;
  private checking: Promise<void> | null = null;
  /** The version the last run was installing. */
  private readonly was: string | null;
  private readonly web: typeof fetch;

  constructor(private readonly o: UpdaterOptions) {
    if (!o.kind) this.state.problem = "This copy cannot update itself. Install Toolstat, and on a Mac open it from Applications.";
    this.web = o.fetch ?? fetch;
    // Before any check or press, so neither can lose its files to it.
    try { rmSync(o.dir, { recursive: true, force: true }); } catch { /* the next download empties it */ }
    this.was = o.pending.read();
    if (this.was) void o.pending.write(null).catch(() => {});
  }

  private get busy(): boolean { return this.state.phase === "downloading" || this.state.phase === "installing"; }

  private set(patch: Partial<UpdateState>): void { this.state = { ...this.state, ...patch }; this.o.onChange(this.state); }

  /** The check at start: an update that was being installed and is not here did not work, and the person hears so. */
  async start(): Promise<void> {
    await this.check();
    const was = this.was;
    if (was && compareVersions(was, this.o.current) > 0 && this.state.phase === "ready") this.set({ problem: `Toolstat ${was} did not install.` });
  }

  /** Looks for a newer release. Nothing about this computer or its usage is sent. */
  check(): Promise<void> {
    if (!this.o.kind || this.busy) return Promise.resolve();
    return (this.checking ??= this.look(this.o.kind).finally(() => { this.checking = null; }));
  }

  private async look(kind: InstallKind): Promise<void> {
    try {
      // GitHub answers 404 while nothing is released.
      const reply = await get(this.web, this.o.feed ?? FEED), next = reply && newerRelease(await reply.json(), this.o.current, kind);
      const found = next && { ...next, sum: await this.sumOf(next) };
      if (this.busy) return; // Update was pressed while this waited
      this.release = found;
      this.o.log("info", "update-check", { found: found?.version ?? null });
      this.set({ phase: found ? "ready" : "idle", version: found?.version ?? null, note: found?.note ?? "", page: found?.page ?? "", checkedAt: Date.now(), problem: null });
    } catch (e) {
      this.o.log("warn", "update-check", { error: (e as Error).message });
      // An update found earlier still stands.
      if (!this.release && !this.busy) this.set({ problem: e instanceof UpdateProblem ? e.message : "Toolstat couldn't reach GitHub to look for an update." });
    }
  }

  /** The sum of the release's file from the list the release key signed. */
  private async sumOf(r: Release): Promise<string> {
    const [sums, signature] = await Promise.all([r.sums, r.signature].map(async (url) => (await get(this.web, url))?.text() ?? ""));
    const sum = signedSums(sums, signature, this.o.key ?? RELEASE_KEY)?.get(r.asset.name);
    if (!sum) throw new UpdateProblem(`Toolstat ${r.version} is on GitHub, but it is not signed with Toolstat's key, so it is not offered.`);
    return sum;
  }

  /** The person pressed Update. */
  async install(): Promise<void> {
    const r = this.release, kind = this.o.kind;
    if (!r || !kind || this.state.phase !== "ready") return;
    this.set({ phase: "downloading", percent: 0, problem: null });
    try {
      const file = await this.download(r);
      this.set({ phase: "installing", percent: 100 });
      await this.o.pending.write(r.version);
      this.o.log("info", "update-install", { version: r.version, kind });
      this.o.quit(await this.replace(kind, file));
    } catch (e) {
      this.o.log("warn", "update-failed", { version: r.version, error: (e as Error).message });
      await this.o.pending.write(null).catch(() => {});
      this.set({ phase: "ready", problem: e instanceof UpdateProblem ? e.message : "The update did not finish. Nothing was changed." });
    }
  }

  private async download(r: Release & { sum: string }): Promise<string> {
    await rm(this.o.dir, { recursive: true, force: true });
    await mkdir(this.o.dir, { recursive: true });
    const file = join(this.o.dir, basename(r.asset.name)), stalled = new AbortController(), { signal } = stalled;
    const size = () => { try { return statSync(file).size; } catch { return 0; } };
    let got = 0, moved = performance.now();
    const timer = setInterval(() => {
      const now = size(), percent = Math.min(99, Math.floor((now / r.asset.size) * 100));
      if (now !== got) { got = now; moved = performance.now(); }
      else if (performance.now() - moved > (this.o.stallMs ?? STALL_MS)) stalled.abort();
      if (percent !== this.state.percent) this.set({ percent });
    }, 500);
    try {
      const res = await this.web(r.asset.url, { signal });
      if (!res.ok || !res.body) throw new UpdateProblem("The download failed. Nothing was changed.");
      await pipeline(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), createWriteStream(file), { signal });
    } finally { clearInterval(timer); }
    if (await sha256(file) !== r.sum) throw new UpdateProblem("The download was damaged, so it was not installed.");
    return file;
  }

  /** Installs the checked file, or starts what installs it once this app has ended. True when the app opens itself again. */
  private async replace(kind: InstallKind, file: string): Promise<boolean> {
    if (kind === "windows") {
      await started(file, ["/S", "--updated", "--force-run"]);
      return false;
    }
    if (kind === "deb") {
      // The system asks for the password in its own window; Toolstat never sees it.
      const code = await ended("pkexec", ["apt-get", "install", "-y", file]);
      if (code) throw new UpdateProblem(code === 126 || code === 127 ? "The update needs your computer password. Nothing was changed." : "The system could not install the package. Nothing was changed.");
      return true;
    }
    if (kind === "appimage") {
      const now = this.o.appImage!, next = `${now}.new`;
      try {
        await copyFile(file, next);
        await chmod(next, 0o755);
        await rename(next, now);
      } catch (e) { await rm(next, { force: true }).catch(() => {}); throw e; } // as on a full disk
      return true;
    }
    const app = this.o.exe.replace(/\/Contents\/MacOS\/[^/]+$/, ""), out = join(this.o.dir, "new"), script = join(this.o.dir, "swap.sh");
    if (await ended("/usr/bin/ditto", ["-x", "-k", file, out]) || !existsSync(join(out, "Toolstat.app", "Contents", "MacOS"))) throw new UpdateProblem("The update could not be unpacked. Nothing was changed.");
    await writeFile(script, macSwap);
    await started("/bin/sh", [script, String(process.pid), join(out, "Toolstat.app"), app, join(this.o.dir, "old.app"), "/usr/bin/open", macTarget(app)]);
    return false;
  }
}

/** A failure in words for the person. */
class UpdateProblem extends Error {}
