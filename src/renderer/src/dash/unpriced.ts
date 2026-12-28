// What a cost chart says about responses it cannot price: a count beside the priced sum, never $0.
import type { GroupDim } from "@shared/dashboards";
import type { Totals } from "@shared/dashdata";
import { fmtCount } from "@shared/query";

export const responses = (n: number) => `${fmtCount(n)} ${n === 1 ? "response" : "responses"}`;
export const cellText = (v: number | null, n: number, fmt: (v: number) => string) => (v == null ? (n ? `Unpriced · ${responses(n)}` : "Not reported") : n ? `${fmt(v)} + ${fmtCount(n)} unpriced` : fmt(v));

export function noteText(models: { model: string; responses: number }[], name: (g: GroupDim, k: string) => string, hide: boolean) {
  const total = models.reduce((a, m) => a + m.responses, 0);
  const head = `${fmtCount(total)} unpriced ${total === 1 ? "response" : "responses"} not included`;
  if (hide) return `${head}, from ${models.length} ${models.length === 1 ? "model" : "models"}`;
  return `${head}: ${models.slice(0, 3).map((m) => `${name("model", m.model)} ${fmtCount(m.responses)}`).join(", ")}${models.length > 3 ? `, ${models.length - 3} more models` : ""}`;
}

export const unpricedOnly = (t: Totals) => t.responses > 0 && t.unpriced === t.responses;
const unpricedPart = (t: Totals) => t.unpriced / t.responses;
/**
 * A cost change compares priced sums, so neither period may be wholly unpriced, nor have a price for far more of its
 * responses than the other: then the change is one of prices, not of use. An empty previous period still reads New.
 */
export const costComparable = (cur: Totals, prev: Totals) => !unpricedOnly(cur) && !unpricedOnly(prev) && (!cur.responses || !prev.responses || Math.abs(unpricedPart(cur) - unpricedPart(prev)) <= 0.1);
