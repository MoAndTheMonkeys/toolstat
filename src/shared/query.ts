// Local calendar periods and number formatting, shared by the dashboards and Limits.
// Token categories never overlap: input (uncached) + cache read + cache write + output = total.
import type { DashRange, Interval, UsageRecord } from "./types";

export const H = 3600e3;
export const D = 24 * H;

/** `cal` ranges start at the local day, week (Monday) or month and run to now; the previous period has the same length. */
export const RANGES: Record<DashRange, { label: string; short: string; hours: number | null; days: number | null; cal?: "day" | "week" | "month" }> = {
  "24h": { label: "Past 24 hours", short: "24h", hours: 24, days: null },
  "7d": { label: "Past 7 days", short: "7d", hours: null, days: 7 },
  "30d": { label: "Past 30 days", short: "30d", hours: null, days: 30 },
  "90d": { label: "Past 90 days", short: "90d", hours: null, days: 90 },
  today: { label: "Today", short: "Today", hours: null, days: null, cal: "day" },
  week: { label: "This week", short: "Week", hours: null, days: null, cal: "week" },
  month: { label: "This month", short: "Month", hours: null, days: null, cal: "month" },
};

export const totalOf = (r: UsageRecord) => r.input + (r.cacheRead ?? 0) + (r.cacheWrite ?? 0) + r.output;

export const OTHER = "__other";
export const UNATTRIBUTED = "__none";

// ------------------------------------------------------------------ local calendar

/** Start of the local hour containing t; subtracts within the instant so a repeated DST hour stays itself. */
export const floorHour = (t: number) => { const d = new Date(t); return t - (d.getMinutes() * 60e3 + d.getSeconds() * 1e3 + d.getMilliseconds()); };
export const floorDay = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
/** Start of the local day `n` days from the day of t. Counted from the date, not from t: a day whose clock skips midnight starts at 1:00, and later days must not. */
export const addDays = (t: number, n: number) => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n).getTime(); };
export const floorWeek = (t: number) => addDays(t, -((new Date(t).getDay() + 6) % 7));
export const floorMonth = (t: number) => addDays(t, 1 - new Date(t).getDate());
const nextBucket = (t: number, iv: Interval) => (iv === "hour" ? t + H : addDays(t, iv === "day" ? 1 : 7));
const floorFor = (iv: Interval) => (iv === "hour" ? floorHour : iv === "day" ? floorDay : floorWeek);

export interface Bucket { t: number; end: number; partial: boolean; current: boolean }
export interface Period { start: number; end: number; length: number; prevStart: number; prevEnd: number; buckets: Bucket[] }

export function period(range: DashRange, interval: Interval, now: number): Period {
  const R = RANGES[range];
  const start = R.cal ? (R.cal === "day" ? floorDay : R.cal === "week" ? floorWeek : floorMonth)(now) : R.hours ? floorHour(now) - (R.hours - 1) * H : addDays(floorDay(now), -(R.days! - 1));
  const end = now + 1;
  const length = end - start;
  const fl = floorFor(interval);
  const buckets: Bucket[] = [];
  for (let b = fl(start); b < end; b = nextBucket(b, interval)) {
    const nb = nextBucket(b, interval);
    const s = Math.max(b, start);
    const e = Math.min(nb, end);
    buckets.push({ t: s, end: e, partial: s > b || nb > end, current: nb > now });
  }
  return { start, end, length, prevStart: start - length, prevEnd: start, buckets };
}

export function fmtTokens(n: number | null): string {
  if (n == null) return "Not reported";
  if (n === 0) return "0";
  const a = Math.abs(n);
  for (const [d, s] of [[1e12, "T"], [1e9, "B"], [1e6, "M"], [1e3, "K"]] as const) {
    if (a >= d * 0.9995) { // 999,500 rounds to 1M, not to 1000K
      const v = n / d;
      const t = Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2);
      return (t.includes(".") ? t.replace(/\.?0+$/, "") : t) + s;
    }
  }
  return String(Math.round(n));
}

/** A count, written like the amounts beside it whatever language the computer is set to: 1,234. */
export const fmtCount = (n: number) => n.toLocaleString("en-US");

export function fmtUSD(n: number | null): string {
  if (n == null) return "Unpriced";
  if (n > 0 && n < 0.01) return "<$0.01";
  return "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const fmtDayShort = (t: number) => { const d = new Date(t); return `${MON[d.getMonth()]} ${d.getDate()}`; };
/** "2026-10-19" or an ISO time -> "19 Oct 2026". Unparseable input is returned unchanged. */
export const fmtDate = (iso: string) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso); return m ? `${Number(m[3])} ${MON[Number(m[2]) - 1]} ${m[1]}` : iso; };
export const fmtClock = (t: number) => { const d = new Date(t); const h = d.getHours(); return `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };

