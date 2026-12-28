// Snapshot from the main process, kept current through pushed updates.
import { useEffect, useState } from "react";
import type { AppSnapshot, ToolstatApi, UsageRecord, WirePatch } from "@shared/types";
import { fromWire, type Keyed } from "@shared/wire";

declare global {
  interface Window { toolstat: ToolstatApi }
}
export const api = window.toolstat;

/** The main process's state. While the window is hidden, updates are kept and drawn once it shows again. */
export function useSnapshot(): AppSnapshot | null {
  const [snap, setSnap] = useState<AppSnapshot | null>(null);
  useEffect(() => {
    let alive = true, waiting: Partial<AppSnapshot> | null = null;
    const keyed: Keyed = new Map();
    let records: UsageRecord[] = [];
    const take = <T extends WirePatch>(patch: T) => { const p = fromWire(patch, keyed, records); if (p.records) records = p.records; return p; };
    const draw = () => { if (document.hidden || !waiting) return; const p = waiting; waiting = null; setSnap((s) => (s ? { ...s, ...p } : s)); };
    const off = api.onUpdate((patch) => { waiting = { ...waiting, ...take(patch) }; draw(); });
    document.addEventListener("visibilitychange", draw);
    // Without its first answer the page is a logo for good, so a failed one is asked for again.
    const first = () => void api.getSnapshot().then((s) => { if (!alive) return; waiting = null; setSnap(take(s) as AppSnapshot); }, (e) => { if (!alive) return; api.log("error", "snapshot", { message: String(e) }); setTimeout(first, 1000); });
    first();
    return () => { alive = false; off(); document.removeEventListener("visibilitychange", draw); };
  }, []);
  return snap;
}
