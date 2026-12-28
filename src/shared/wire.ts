// What crosses IPC and the preload bridge between the main process and the page (see WireSnapshot).
import type { AppSnapshot, RecordChange, UsageRecord, WirePatch } from "./types";

/** Records by response identity, the key that drops repeated copies (mergeKeyed in the main process). */
export type Keyed = Map<string, UsageRecord>;
/** A patch as the main process builds it: the whole history by key, or a live read's change. */
export type Patch = Omit<Partial<AppSnapshot>, "records"> & { keyed?: Keyed; change?: RecordChange };

/** Record lists that grew from one another by new records at their end share a line. */
const lines = new WeakMap<UsageRecord[], object>();
/** The records `now` adds at the end of `was`; null when it is not `was` with only new records after it. */
export function addedSince(was: UsageRecord[], now: UsageRecord[]): UsageRecord[] | null {
  if (was === now) return [];
  const line = lines.get(now);
  return line && line === lines.get(was) && now.length >= was.length ? now.slice(was.length) : null;
}

const byTime = (a: UsageRecord, b: UsageRecord) => a.ts - b.ts;

/** Main process: send the whole history as two JSON strings; a change and everything else as they are. */
export function toWire({ keyed, ...rest }: Patch): WirePatch {
  if (!keyed) return rest;
  const entries = [...keyed].sort((a, b) => byTime(a[1], b[1]));
  return { ...rest, recordsJson: JSON.stringify(entries.map(([, r]) => r)), keysJson: JSON.stringify(entries.map(([k]) => k)) };
}

/**
 * Page: bring `keyed` to what the patch says and return its records in time order. A patch without records or a
 * change stays without them, so a status update keeps current records. Given `last`, the records this returned
 * before, a change that only adds new keys at or after the newest record extends it instead of sorting them all.
 */
export function fromWire<T extends WirePatch>({ recordsJson, keysJson, change, ...rest }: T, keyed: Keyed, last?: UsageRecord[]): Omit<T, "recordsJson" | "keysJson" | "change"> & { records?: UsageRecord[] } {
  if (recordsJson !== undefined) {
    const records = JSON.parse(recordsJson) as UsageRecord[], keys = JSON.parse(keysJson!) as string[];
    keyed.clear();
    keys.forEach((k, i) => keyed.set(k, records[i]));
    return { ...rest, records };
  }
  if (!change) return rest;
  const newest = last?.at(-1)?.ts ?? -Infinity;
  const append = !!last && !change.removed.length && !change.changed.length && change.added.every(([k, r]) => !keyed.has(k) && r.ts >= newest);
  for (const k of change.removed) keyed.delete(k);
  for (const [k, r] of [...change.added, ...change.changed]) keyed.set(k, r);
  if (append) {
    const records = last!.concat(change.added.map(([, r]) => r).sort(byTime));
    if (!lines.has(last!)) lines.set(last!, {});
    lines.set(records, lines.get(last!)!);
    return { ...rest, records };
  }
  return { ...rest, records: [...keyed.values()].sort(byTime) };
}
