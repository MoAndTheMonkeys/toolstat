import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { autostartEntry, autostartFile, launcher, setLinuxAutostart } from "../src/main/autostart";

let dirs: string[] = [];
afterEach(async () => { for (const d of dirs) await rm(d, { recursive: true, force: true }); dirs = []; });

it("writes the XDG autostart entry when turned on and removes it when turned off", () => {
  const d = mkdtempSync(join(tmpdir(), "toolstat-auto-")); dirs.push(d);
  const file = autostartFile(d);
  expect(file).toBe(join(d, "autostart", "toolstat.desktop"));
  setLinuxAutostart(true, "/opt/Toolstat/toolstat", file);
  const text = readFileSync(file, "utf8");
  expect(text).toContain("[Desktop Entry]\nType=Application\nName=Toolstat\n");
  expect(text).toContain('Exec="/opt/Toolstat/toolstat"\n');
  setLinuxAutostart(false, "/opt/Toolstat/toolstat", file);
  expect(existsSync(file)).toBe(false);
  setLinuxAutostart(false, "/opt/Toolstat/toolstat", file);
});

it("quotes an AppImage path with spaces and special characters", () => {
  expect(autostartEntry('/home/user/My Apps/Usage"board$1.AppImage')).toContain('Exec="/home/user/My Apps/Usage\\\\"board\\\\$1.AppImage"');
});

it("names the AppImage only when this process runs from it, and escapes % for the Exec line", () => {
  expect(launcher({ APPIMAGE: "/a/U.AppImage", APPDIR: "/tmp/.mount_U" }, "/tmp/.mount_U/toolstat")).toBe("/a/U.AppImage");
  // Started from inside another AppImage: APPIMAGE is inherited, but this binary is not in its APPDIR.
  expect(launcher({ APPIMAGE: "/a/Other.AppImage", APPDIR: "/tmp/.mount_O" }, "/opt/Toolstat/toolstat")).toBe("/opt/Toolstat/toolstat");
  expect(launcher({}, "/opt/Toolstat/toolstat")).toBe("/opt/Toolstat/toolstat");
  expect(autostartEntry("/home/user/100%/U.AppImage")).toContain('Exec="/home/user/100%%/U.AppImage"');
});
