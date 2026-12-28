// When Toolstat read a limit reading. A successful read is not evidence of fresh data, so this time is
// never shown as the age of the data.
import { fmtClock } from "./query";
import { TOOL_NAMES, type LimitReading } from "./types";

export function readAtText(r: LimitReading): string {
  return `Read from ${TOOL_NAMES[r.tool]} at ${fmtClock(r.observedAt)}`;
}
