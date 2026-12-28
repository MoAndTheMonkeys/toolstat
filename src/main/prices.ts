// Public model prices: LiteLLM's file, refreshed at most once a day, saved locally, with a dated copy
// bundled in the app for first use offline.
import { readdirSync, readFileSync } from "node:fs";
import type { PriceTable } from "@shared/types";
import { PICK_VERSION, pickPrices } from "@shared/prices-pick.mjs";
import type { JsonStore } from "./store";

export const PRICE_URL = "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";
const DAY = 24 * 3600e3;
/** JSON with every object's keys in order, so a list the source reordered compares equal. */
const canonical = (v: unknown) => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x));
/** Every fetched list is kept here by date, since the public file has no history and a past price cannot be fetched later. */
export const ARCHIVE = "prices-archive";

export function loadBundled(path: string): PriceTable {
  try {
    const b = JSON.parse(readFileSync(path, "utf8"));
    return { fetchedAt: b.fetchedAt, source: "bundled", lastError: null, pick: b.pick, models: b.models ?? {} };
  } catch {
    return { fetchedAt: "unknown", source: "bundled", lastError: "Bundled price list missing", models: {} };
  }
}

const isTable = (v: unknown): v is PriceTable => !!v && typeof v === "object" && typeof (v as PriceTable).fetchedAt === "string" && !!(v as PriceTable).models;

export class Prices {
  table: PriceTable;
  private lastAttempt = 0;

  constructor(private readonly store: JsonStore, bundledPath: string, private readonly fetchImpl: typeof fetch = fetch) {
    const saved = store.read<PriceTable | null>("prices.json", null, (v): v is PriceTable | null => v === null || isTable(v));
    const bundled = loadBundled(bundledPath);
    // A list saved by an older picker lacks what the new one keeps, such as long-prompt prices; the bundled copy and the next fetch replace it.
    // Without a usable bundled copy, any saved list beats pricing nothing.
    const current = saved?.pick === PICK_VERSION || (saved && !Object.keys(bundled.models).length) ? saved : null;
    this.table = current && (current.fetchedAt >= bundled.fetchedAt || !Object.keys(bundled.models).length) ? { ...current, source: "saved", lastError: null } : bundled;
    if (this.table.source === "saved") void this.archive(this.table);
  }

  /** The newest kept list: its date and its prices in a key-order-free form. */
  private newest: { date: string; models: string } | null | undefined;
  /**
   * Keep a fetched list under its date, unless its prices equal the newest kept list's. A list older than the newest
   * kept one, such as a saved list whose save failed after a later archive, fills only a missing day.
   */
  private async archive(t: PriceTable): Promise<void> {
    if (this.newest === undefined) {
      let date: string | undefined;
      try { date = readdirSync(this.store.path(ARCHIVE)).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().pop()?.slice(0, 10); } catch { /* none yet */ }
      this.newest = date ? { date, models: canonical(this.store.read<PriceTable | null>(`${ARCHIVE}/${date}.json`, null)?.models ?? null) } : null;
    }
    const models = canonical(t.models), was = this.newest;
    if (was && t.fetchedAt < was.date) {
      if (this.store.read<PriceTable | null>(`${ARCHIVE}/${t.fetchedAt}.json`, null)) return;
    } else {
      if (was && models === was.models) return;
      this.newest = { date: t.fetchedAt, models };
    }
    await this.store.write(`${ARCHIVE}/${t.fetchedAt}.json`, { ...t, source: "live", lastError: null }).catch(() => { this.newest = undefined; });
  }

  /** Refresh when the list is older than a day. Failure keeps the current list and records why. */
  async refreshIfDue(now = Date.now()): Promise<boolean> {
    const age = now - Date.parse(this.table.fetchedAtIso ?? this.table.fetchedAt);
    // A time ahead of now is from a clock since set right: it says nothing about the list's age.
    if (this.table.source !== "bundled" && age >= 0 && age < DAY) return false;
    if (Math.abs(now - this.lastAttempt) < 15 * 60e3) return false; // retry an offline failure after 15 minutes
    this.lastAttempt = now;
    try {
      const res = await this.fetchImpl(PRICE_URL, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const models = pickPrices(await res.json());
      if (Object.keys(models).length < 10) throw new Error("Price list looked incomplete");
      const iso = new Date(now).toISOString();
      this.table = { fetchedAt: iso.slice(0, 10), fetchedAtIso: iso, source: "live", lastError: null, pick: PICK_VERSION, models };
      await this.store.write("prices.json", this.table).catch(() => { /* the live list still applies until restart */ });
      await this.archive(this.table);
      return true;
    } catch (e) {
      const msg = (e as Error).message || "";
      // Node's fetch says only "fetch failed" when the network is unreachable, and Chromium's names its own code.
      const offline = !msg || msg === "fetch failed" || /^net::ERR_|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|timeout|aborted/i.test(msg);
      this.table = { ...this.table, lastError: offline ? "couldn't reach the public price list (offline?)" : msg };
      return true;
    }
  }
}
