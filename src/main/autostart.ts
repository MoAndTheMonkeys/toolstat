// Start at sign-in on Linux, where Electron has no login-item support: the XDG autostart folder that GNOME, KDE and
// other desktops read at sign-in (freedesktop Desktop Application Autostart Specification).
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const autostartFile = (configHome = process.env.XDG_CONFIG_HOME || join(homedir(), ".config")) => join(configHome, "autostart", "toolstat.desktop");

/** The entry for `exec`, the AppImage itself when run as one (APPIMAGE), else the installed binary. */
export function autostartEntry(exec: string): string {
  // Exec quoting: inside double quotes, ", `, $ and \ take a backslash; the file's own string escaping then doubles it.
  const quoted = '"' + exec.replace(/["`$\\]/g, (c) => "\\\\" + c).replace(/%/g, "%%") + '"';
  return ["[Desktop Entry]", "Type=Application", "Name=Toolstat", "Comment=Coding-tool usage on this computer", `Exec=${quoted}`, "Terminal=false", "X-GNOME-Autostart-enabled=true", ""].join("\n");
}

/** The AppImage file when this process runs from one (its APPDIR holds this binary); APPIMAGE alone is inherited by children. */
export function launcher(env: NodeJS.ProcessEnv = process.env, execPath = process.execPath): string {
  return env.APPIMAGE && env.APPDIR && execPath.startsWith(env.APPDIR) ? env.APPIMAGE : execPath;
}

export function setLinuxAutostart(on: boolean, exec = launcher(), file = autostartFile()): void {
  if (!on) { rmSync(file, { force: true }); return; }
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, autostartEntry(exec));
}
