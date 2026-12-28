// When Toolstat read a limit reading. A successful read is not evidence of fresh data, so this time is
// never shown as the age of the data.
import { fmtClock, fmtDayShort } from "./query";
import { TOOL_NAMES, type LimitReading } from "./types";

export function readAtText(r: LimitReading): string {
  const asOf = r.freshness?.kind === "reported" ? r.freshness.asOf : null;
  const data = asOf != null && asOf !== r.observedAt ? `Usage as of ${fmtDayShort(asOf)}, ${fmtClock(asOf)} · ` : "";
  return `${data}Read from ${TOOL_NAMES[r.tool]} at ${fmtClock(r.observedAt)}`;
}
