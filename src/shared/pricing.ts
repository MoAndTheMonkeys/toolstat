// API-equivalent cost estimate from recorded tokens and public prices.
import { TOOLS } from "./tool-table";
import type { ModelPrice, PriceTable, TokenType, UsageRecord } from "./types";

/**
 * Find a model's price: exact name, then without a date suffix. Kimi Code names Moonshot's models
 * kimi-code/k3 for kimi-k3. Unknown models are unpriced.
 */
export function priceLookup(table: PriceTable): (model: string) => ModelPrice | null {
  const memo = new Map<string, ModelPrice | null>();
  return (model) => {
    if (memo.has(model)) return memo.get(model)!;
    const m = table.models;
    const candidates = [model, model.replace(/-\d{8}$/, ""), model.replace(/-\d{4}-\d{2}-\d{2}$/, ""), model.replace(/^kimi-code\/(k\d)/, "kimi-$1")];
    let found: ModelPrice | null = null;
    for (const c of candidates) if (m[c]) { found = m[c]; break; }
    memo.set(model, found);
    return found;
  };
}

/** Price of one category of a record, or null when a needed price is missing. Zero tokens cost 0. */
export function costPart(r: UsageRecord, type: TokenType, p: ModelPrice | null): number | null {
  if (!p) return null;
  switch (type) {
    case "input":
      return r.input === 0 ? 0 : p.input == null ? null : r.input * p.input;
    case "output":
      return r.output === 0 ? 0 : p.output == null ? null : r.output * p.output;
    case "cacheRead":
      return !r.cacheRead ? 0 : p.cacheRead == null ? null : r.cacheRead * p.cacheRead; // not reported: nothing to price
    case "cacheWrite": {
      if (r.cacheWrite == null) return 0; // not reported: nothing recorded to price
      if (r.cacheWrite === 0) return 0;
      const oneHour = Math.min(r.cacheWrite1h, r.cacheWrite);
      const short = r.cacheWrite - oneHour;
      const hourPrice = p.cacheWrite1h ?? null;
      if ((short > 0 && p.cacheWrite == null) || (oneHour > 0 && hourPrice == null)) return null;
      return short * (p.cacheWrite ?? 0) + oneHour * (hourPrice ?? 0);
    }
  }
}

/**
 * The prices that apply to a record: the long-prompt tier when its prompt passes the vendor's size. A Grok record
 * sums a turn's model calls, so a turn past the size says nothing about each call and stays unpriced.
 */
function priceFor(r: UsageRecord, p: ModelPrice): ModelPrice | null {
  const a = p.above, prompt = r.input + (r.cacheRead ?? 0) + (r.cacheWrite ?? 0);
  if (!a || prompt < a.at) return p;
  // A prompt of exactly the size: OpenAI's tier starts above it; xAI's docs disagree, so it is unpriced there.
  if (prompt === a.at) return a.atSizeUnknown ? null : p;
  if (TOOLS[r.tool].sums) return null;
  return { input: a.input, output: a.output, cacheRead: a.cacheRead, cacheWrite: a.cacheWrite, cacheWrite1h: a.cacheWrite1h ?? null };
}

/** A record's estimate by token type, at the prices that apply to it; null exactly when the record is unpriced. */
export function costParts(r: UsageRecord, base: ModelPrice | null): Record<TokenType, number> | null {
  if (!base || r.inputUnsplit) return null;
  const p = priceFor(r, base);
  if (!p) return null;
  const out = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  for (const t of ["input", "cacheRead", "cacheWrite", "output"] as const) {
    const c = costPart(r, t, p);
    if (c == null) return null;
    out[t] = c;
  }
  return out;
}

/**
 * Whole-record estimate. If any category with tokens lacks a price the record is unpriced, so a
 * partial figure is never presented as the full estimate.
 */
export function costOf(r: UsageRecord, base: ModelPrice | null): number | null {
  const c = costParts(r, base);
  return c && c.input + c.cacheRead + c.cacheWrite + c.output;
}
