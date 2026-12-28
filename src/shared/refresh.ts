// What a finished manual history read tells the user: only what that read itself found.
import type { HistoryChange } from "./types";

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/**
 * The message for a finished read. `change` compares the history before and after that read response by
 * response (new, changed in place, removed); `errors` are files it couldn't read, whose earlier records
 * are kept. An automatic read just before may already have shown newer usage; this read then truthfully
 * finds nothing more.
 */
export function rescanMessage(change: HistoryChange, errors: string[], saveError?: string): string {
  const read = readMessage(change, errors);
  return saveError ? `${read} Couldn't save the history cache on this computer (${saveError}); the next start reads these files again.` : read;
}

function readMessage(change: HistoryChange, errors: string[]): string {
  const parts = [
    change.added && count(change.added, "new response"),
    change.changed && `${count(change.changed, "response")} changed`,
    change.removed && `${count(change.removed, "response")} removed`,
  ].filter(Boolean).join(", ");
  if (errors.length) return `${parts ? `History partly read: ${parts}. ` : ""}Some history files couldn't be read: ${errors[0]}${errors.length > 1 ? ` (and ${errors.length - 1} more)` : ""}. Their earlier records are kept.`;
  return parts ? `History read: ${parts}.` : "History is up to date: no new, changed or removed responses since the last read.";
}
