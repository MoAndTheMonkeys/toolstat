// The variables a person's terminal has and a desktop-launched app does not: PATH, each tool's folder variable, its
// sign-in variables and the proxies. Read by name only, after Start, and kept in this process for the tools it runs.
import { spawn } from "node:child_process";
import { delimiter } from "node:path";
import { TOOL_IDS, TOOLS } from "@shared/tool-table";

const PROXY = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"];
export const WANTED = [...new Set([
  ...TOOL_IDS.flatMap((t) => [...(TOOLS[t].homeVar ? [TOOLS[t].homeVar] : []), ...(TOOLS[t].env ?? []), ...TOOLS[t].history.flatMap((h) => /^\$(\w+)/.exec(h)?.[1] ?? [])]),
  ...PROXY, ...PROXY.map((p) => p.toLowerCase()), "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "XDG_DATA_HOME", "XDG_CONFIG_HOME", "NVM_DIR",
])];

const MARK = "toolstat-env:";
const shellScript = ["PATH", ...WANTED].map((n) => `printf '\\n${MARK}%s=%s\\n' ${n} "$${n}"`).join("; ");
// PowerShell expands %NAME% in registry values, and its output is UTF-8 here, which reg.exe's is not.
const winScript = `[Console]::OutputEncoding = [Text.Encoding]::UTF8; foreach ($n in '${["PATH", ...WANTED].join("','")}') { foreach ($s in 'Machine','User') { $v = [Environment]::GetEnvironmentVariable($n, $s); if ($v) { '${MARK}' + $n + '=' + $v } } }`;

/** The marked lines of a script's output; a name printed twice (a computer's PATH, then the person's) keeps both. */
export function parseEnv(out: string): Record<string, string[]> {
  const env: Record<string, string[]> = {};
  for (const line of out.split(/\r?\n/)) {
    const m = line.startsWith(MARK) ? /^(\w+)=(.+)$/.exec(line.slice(MARK.length)) : null;
    if (m) (env[m[1]] ??= []).push(m[2]);
  }
  return env;
}

/** Adds what was read to `env`: PATH folders not there yet, first on Mac and Linux where the app's own PATH is the bare one; other variables only where unset. */
export function mergeEnv(env: NodeJS.ProcessEnv, read: Record<string, string[]>, win = process.platform === "win32"): void {
  const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  const own = (env[key] ?? "").split(delimiter), theirs = (read.PATH ?? []).join(delimiter).split(delimiter);
  env[key] = [...new Set((win ? [...own, ...theirs] : [...theirs, ...own]).filter(Boolean))].join(delimiter);
  for (const n of WANTED) if (read[n] && !env[n]) env[n] = read[n].at(-1);
}

/** A shell that hangs past `timeout` is killed, and the app goes on with its own variables: an interactive one ignores SIGTERM, and a question gets the end of input. */
export async function readUserEnv(timeout = 10_000): Promise<void> {
  // Test hooks: a drive with a stand-in home keeps the variables it was given.
  if (process.env.TOOLSTAT_KEEP_ENV || process.env.TOOLSTAT_MADE_UP_HOME) return;
  const win = process.platform === "win32";
  const [cmd, args] = win ? ["powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", winScript]] : [process.env.SHELL || "/bin/bash", ["-ilc", shellScript]];
  const out = await new Promise<string>((resolve) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "ignore"], detached: !win, windowsHide: true });
    let said = "";
    // Its own group goes with it: what an rc file started would hold the output open.
    const timer = setTimeout(() => { try { if (win) p.kill(); else process.kill(-p.pid!, "SIGKILL"); } catch { /* it has just ended */ } p.stdout.destroy(); resolve(said); }, timeout);
    p.stdout.setEncoding("utf8").on("data", (d: string) => { said += d; });
    p.once("error", () => { clearTimeout(timer); resolve(""); }).once("close", () => { clearTimeout(timer); resolve(said); });
  });
  mergeEnv(process.env, parseEnv(out), win);
}
