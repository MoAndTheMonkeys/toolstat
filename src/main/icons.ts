// Project icons: a project's own favicon or app icon from well-known places in its folder, as a data URL.
// Only these file names are opened, only for project folders found in recorded usage, and only when the
// person keeps "Project icons" on in Settings. A project without one gets a two-letter tile on the page.
import { promises as fsp } from "node:fs";
import { extname, join } from "node:path";

export const ICON_FILES = [
  "favicon.svg", "favicon.png", "favicon.ico",
  "public/favicon.svg", "public/favicon.png", "public/favicon.ico", "public/logo.svg", "public/icon.png",
  "app/favicon.ico", "app/icon.png", "app/icon.svg", "src/app/favicon.ico", "src/app/icon.png", "src/app/icon.svg",
  "static/favicon.png", "static/favicon.ico", "assets/icon.png", "assets/logo.svg", "assets/logo.png",
  "build/icon.png", "build/icon.svg", "resources/icon.png", "icon.png", "icon.svg", "logo.svg", "logo.png",
];
const MIME: Record<string, string> = { ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };
const MAX_BYTES = 256 * 1024;

const cache = new Map<string, string | null>();

export async function projectIcon(folder: string): Promise<string | null> {
  if (cache.has(folder)) return cache.get(folder)!;
  let found: string | null = null;
  for (const rel of ICON_FILES) {
    const p = join(folder, rel);
    try {
      const st = await fsp.stat(p);
      if (!st.isFile() || st.size === 0 || st.size > MAX_BYTES) continue;
      found = `data:${MIME[extname(p).toLowerCase()]};base64,${(await fsp.readFile(p)).toString("base64")}`;
      break;
    } catch { /* not there */ }
  }
  cache.set(folder, found);
  return found;
}
