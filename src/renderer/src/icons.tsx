// Project icons: the project's own favicon or app icon when its folder has one, else a two-letter tile in
// the project's colour. Icons are fetched once per folder from the main process (main/icons.ts).
import { useEffect, useState } from "react";
import { initials } from "@shared/projects";
import { UNATTRIBUTED } from "@shared/query";
import { api } from "./app-state";

const cache = new Map<string, string | null>();
const listeners = new Set<() => void>();
let enabled = true;

/** Ask for the icons of folders not asked about yet; while the setting is off, tiles only. */
export function useProjectIconLoader(paths: readonly string[], on: boolean) {
  const key = paths.join("\n");
  useEffect(() => {
    enabled = on;
    listeners.forEach((f) => f());
    const need = paths.filter((p) => p !== UNATTRIBUTED && !cache.has(p));
    if (!on || !need.length) return;
    for (const p of need) cache.set(p, null);
    void api.projectIcons(need).then((r) => { for (const [p, src] of Object.entries(r)) cache.set(p, src); listeners.forEach((f) => f()); }, () => {});
  }, [key, on]); // eslint-disable-line react-hooks/exhaustive-deps
}

export function ProjectIcon({ path, name, color }: { path: string; name: string; color: string }) {
  const [, redraw] = useState(0);
  useEffect(() => { const f = () => redraw((n) => n + 1); listeners.add(f); return () => { listeners.delete(f); }; }, []);
  const src = enabled ? cache.get(path) : null;
  if (path === UNATTRIBUTED) return <span className="picon tile none" aria-hidden="true">–</span>;
  return src ? <img className="picon" src={src} alt="" aria-hidden="true" /> : <span className="picon tile" style={{ background: color }} aria-hidden="true">{initials(name)}</span>;
}
