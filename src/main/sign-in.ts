// Opens a terminal window on a tool's own sign-in command. The person signs in there; Toolstat sees none of it.
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, delimiter, dirname, join } from "node:path";
import { TOOLS, type LimitToolId } from "@shared/tool-table";
import { toolEnv } from "./limits/proc";

const TERMINALS: [string, string[]][] = [["x-terminal-emulator", ["-e"]], ["ptyxis", ["--"]], ["gnome-terminal", ["--"]], ["kgx", ["-e"]], ["konsole", ["-e"]], ["xfce4-terminal", ["-x"]], ["kitty", []], ["alacritty", ["-e"]], ["xterm", ["-e"]]];
const sh = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;

/** The Mac's and Linux's script: it sets the tool's folder itself, since a Mac terminal starts with its own variables, and stays open after a failure. */
export function signInScript(tool: LimitToolId, path: string, home?: string): string {
  const { homeVar, login } = TOOLS[tool];
  return ["#!/bin/sh", ...(homeVar ? [home ? `export ${homeVar}=${sh(home)}` : `unset ${homeVar}`] : []), `if ${sh(path)} ${login}; then exit 0; fi`, 'printf "\\nSign-in did not finish. Press Enter to close."; read -r _', ""].join("\n");
}

/** cmd.exe's line, run in the tool's own folder: a new window that closes once signed in, and waits for a key after a failure. It names no folder, since cmd.exe would act on a `&`, `%` or `^` in one. */
export const signInLine = (tool: LimitToolId, path: string): string => `/d /s /c "start "Sign in to ${TOOLS[tool].name}" cmd.exe /d /s /c "call .\\${basename(path)} ${TOOLS[tool].login} || pause""`;

/** False when no terminal could be opened. */
export async function openSignIn(tool: LimitToolId, path: string, dir: string, home?: string): Promise<boolean> {
  const env = toolEnv(tool, path, home);
  const start = (cmd: string, args: string[], cwd = dir, verbatim = false) => new Promise<boolean>((resolve) => {
    const p = spawn(cmd, args, { cwd, env, detached: true, stdio: "ignore", windowsVerbatimArguments: verbatim, windowsHide: verbatim });
    p.once("error", () => resolve(false));
    p.once("spawn", () => { p.unref(); resolve(true); });
  });
  if (process.platform === "win32") return start(process.env.ComSpec || "cmd.exe", [signInLine(tool, path)], dirname(path), true);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `sign-in-${tool}.command`);
  writeFileSync(file, signInScript(tool, path, home));
  chmodSync(file, 0o700);
  if (process.platform === "darwin") return start("open", [file]);
  const found = TERMINALS.find(([t]) => (process.env.PATH ?? "").split(delimiter).some((d) => existsSync(join(d, t))));
  return !!found && start(found[0], [...found[1], file]);
}
