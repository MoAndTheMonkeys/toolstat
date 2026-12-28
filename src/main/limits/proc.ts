// Run an installed tool as a child process speaking newline-delimited JSON over stdio.
// The child gets its own process group so it and anything it starts are stopped together; on Windows,
// which has no process groups, the tree is ended with taskkill.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { delimiter, dirname } from "node:path";
import { TOOLS, type LimitToolId } from "@shared/tool-table";
import type { LimitState } from "@shared/types";
import { launch } from "../tools";

const win = process.platform === "win32";

/** Variables a parent coding-agent session leaves behind, which would link the child to that session. */
const SESSION_VARS = /^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_AGENT_SDK_VERSION|CLAUDE_CODE_(SESSION|CHILD|MESSAGING|ENTRYPOINT|EXECPATH|SDK|ENABLE_|AUTO_CONNECT|IDE).*|CODEX_(THREAD|SESSION|SANDBOX|CI|INTERNAL).*|ELECTRON_RUN_AS_NODE|ELECTRON_NO_ATTACH_CONSOLE)$/;

export function childEnv(toolPath: string, extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!SESSION_VARS.test(k) && v !== undefined) env[k] = v;
  // Windows spells it Path; keep the one key the system uses.
  const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  const paths = [dirname(toolPath), ...(env[key] ?? "").split(delimiter)].filter(Boolean);
  env[key] = [...new Set(paths)].join(delimiter);
  return { ...env, ...extra };
}

/** A limits check's environment. `home` reads another of the tool's folders; without it the tool uses its own default, never one the app's launcher pointed at. */
export function toolEnv(tool: LimitToolId, toolPath: string, home?: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const { homeVar, quiet } = TOOLS[tool], env = childEnv(toolPath, { ...quiet, ...extra });
  // On Windows the launcher can spell a sign-in variable in any case. The plain object above is case-sensitive.
  if (win) for (const k of Object.keys(env)) {
    const name = k.toUpperCase();
    if (name !== k && (name === homeVar || TOOLS[tool].env?.includes(name))) { env[name] = env[k]; delete env[k]; }
  }
  if (homeVar) { if (home) env[homeVar] = home; else delete env[homeVar]; }
  return env;
}

/** What a tool prints when it does not know the command or option it was given. */
export const UNSUPPORTED = /unrecognized subcommand|unknown (command|option)|unexpected argument|invalid choice|no such command/i;
/** A check that ended without an answer. */
export const failedState = (p: JsonChild, e: unknown): LimitState => (UNSUPPORTED.test(p.stderr()) ? { kind: "unrecognised", detail: "It doesn't know the command its limits are asked with." } : { kind: "error", detail: (e as Error).message });

/** How a child ended before answering. Shown to people, so each is a plain sentence. */
export type ChildEnd = { kind: "status"; code: number } | { kind: "signal"; signal: string } | { kind: "cancelled" } | { kind: "spawn"; reason: string };

const seconds = (ms: number) => { const s = Math.max(1, Math.round(ms / 1000)); return `${s} second${s === 1 ? "" : "s"}`; };

/** `what` names the awaited answer from the tool's side, for example "its startup reply". */
export function endMessage(name: string, end: ChildEnd, what: string): string {
  switch (end.kind) {
    case "status": return `${name} exited with status ${end.code} before sending ${what}.`;
    case "signal": return `${name} was stopped by ${end.signal} before sending ${what}.`;
    case "cancelled": return `The check was cancelled before ${name} sent ${what}.`;
    case "spawn": return `${name} couldn't be started (${end.reason}).`;
  }
}
export const timeoutMessage = (name: string, what: string, ms: number) => `${name} didn't send ${what} within ${seconds(ms)}.`;

/** Is the child (Linux: its whole process group) still there? */
const alive = (pid: number) => { try { process.kill(win ? pid : -pid, 0); return true; } catch { return false; } };

export interface JsonChild {
  child: ChildProcess;
  send(obj: unknown): void;
  /** Resolves with the first message matching `pred`, or rejects on timeout or exit with a sentence naming `what`. */
  next<T = any>(pred: (m: any) => boolean, ms: number, what: string): Promise<T>;
  /** Ends the child and everything it started; resolves once the process group is gone. */
  stop(): Promise<void>;
  stderr(): string;
}

export function spawnJson(path: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; signal?: AbortSignal; name: string }): JsonChild {
  const l = launch(path, args);
  // detached on Windows would open a console window; there the tree is stopped by taskkill instead.
  const child = spawn(l.cmd, l.args, { cwd: opts.cwd, env: opts.env, stdio: ["pipe", "pipe", "pipe"], detached: !win, windowsHide: true, windowsVerbatimArguments: l.verbatim });
  let buf = "";
  let err = "";
  const waiters: { pred: (m: any) => boolean; resolve: (m: any) => void }[] = [];
  const exitWaiters: ((e: ChildEnd) => void)[] = [];
  let exited: ChildEnd | null = null;
  let cancelled = false;
  child.stdout!.setEncoding("utf8");
  const parse = (d: string) => {
    buf += d;
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      let m: unknown;
      try { m = JSON.parse(line); } catch { continue; }
      for (const w of waiters.slice()) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
    }
  };
  child.stdout!.on("data", parse).once("end", () => { if (buf) parse("\n"); });
  child.stderr!.on("data", (d) => { if (err.length < 4000) err += String(d); });
  const onExit = (e: ChildEnd) => { if (exited) return; exited = e; for (const w of exitWaiters.splice(0)) w(e); };
  child.on("error", (e: NodeJS.ErrnoException) => onExit({ kind: "spawn", reason: e.code ?? e.message }));
  // A one-shot command can exit before its last bytes and the end of stdout arrive.
  child.on("close", (code, sig) => onExit(cancelled ? { kind: "cancelled" } : sig ? { kind: "signal", signal: sig } : { kind: "status", code: code ?? 0 }));
  child.stdin!.on("error", () => {});
  let stopping: Promise<void> | null = null;
  let ended: Promise<void> | null = null;
  const killTree = (sig: NodeJS.Signals) => {
    const pid = child.pid;
    if (!pid) return;
    if (win) ended ??= new Promise<void>((resolve) => execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, timeout: 5000 }, (e) => { if (e) ended = null; resolve(); }));
    else try { process.kill(-pid, sig); } catch {}
  };
  // Cancellation ends the child at once; pending waits then fail with the exit.
  const onAbort = () => { cancelled = true; killTree("SIGKILL"); };
  if (opts.signal) { if (opts.signal.aborted) onAbort(); else opts.signal.addEventListener("abort", onAbort, { once: true }); }
  child.on("exit", () => opts.signal?.removeEventListener("abort", onAbort));
  return {
    child,
    send: (obj) => { if (!exited) child.stdin!.write(JSON.stringify(obj) + "\n"); },
    next: (pred, ms, what) =>
      new Promise((resolve, reject) => {
        if (exited) return reject(new Error(endMessage(opts.name, exited, what)));
        const t = setTimeout(() => { done(); reject(new Error(timeoutMessage(opts.name, what, ms))); }, ms);
        const w = { pred, resolve: (m: any) => { done(); resolve(m); } };
        const onEx = (e: ChildEnd) => { done(); reject(new Error(endMessage(opts.name, e, what))); };
        const done = () => { clearTimeout(t); const i = waiters.indexOf(w); if (i >= 0) waiters.splice(i, 1); const j = exitWaiters.indexOf(onEx); if (j >= 0) exitWaiters.splice(j, 1); };
        waiters.push(w);
        exitWaiters.push(onEx);
      }),
    stop: () => {
      if (stopping) return stopping;
      stopping = (async () => {
        // Windows ends the tree before stdin: a tool that exits at end of input leaves its children without a parent,
        // where taskkill no longer finds them.
        if (win) { killTree("SIGTERM"); await ended; }
        try { child.stdin!.end(); } catch {}
        const pid = child.pid;
        if (!pid) return;
        const kill = (sig: NodeJS.Signals | 0) => (sig === 0 ? alive(pid) : (killTree(sig), true));
        const gone = async (ms: number) => {
          const until = Date.now() + ms;
          while (Date.now() < until) { if (!kill(0)) return true; await new Promise((r) => setTimeout(r, 50)); }
          return !kill(0);
        };
        kill("SIGTERM");
        // The whole group, in case a grandchild outlived the tool or SIGTERM is ignored.
        if (!(await gone(2000))) { kill("SIGKILL"); await gone(2000); }
        // A group can be gone while Node has not yet reaped the child itself; wait for that, briefly.
        if (!exited) await new Promise<void>((resolve) => {
          const done = () => { clearTimeout(t); const i = exitWaiters.indexOf(done); if (i >= 0) exitWaiters.splice(i, 1); resolve(); };
          const t = setTimeout(done, 1000);
          exitWaiters.push(done);
        });
      })();
      return stopping;
    },
    stderr: () => err,
  };
}
