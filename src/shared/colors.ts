// Fixed colours: one family per provider, one shade per model inside it, and a stable colour per project. No colour
// depends on how much a model is used; a model keeps the shade it got when it first appeared.
import { TOOL_IDS, TOOLS, type ToolId } from "./tool-table";

export type Family = ToolId | "unknown";
const byTool = <T>(of: (t: ToolId) => T) => Object.fromEntries(TOOL_IDS.map((t) => [t, of(t)])) as Record<ToolId, T>;
export const FAMILY_BASE: Record<Family, string> = { ...byTool((t) => TOOLS[t].color), unknown: "#6B7280" };
/** Tools that run other companies' models: a model they run keeps the colour of its name, not the tool's. */
export const HARNESS: ReadonlySet<ToolId> = new Set(TOOL_IDS.filter((t) => TOOLS[t].harness));
export const FAMILY_NAME: Record<Family, string> = { ...byTool((t) => TOOLS[t].short), unknown: "Other" };

/** Known models by name; the first match wins. */
const KNOWN = TOOL_IDS.flatMap((t) => (TOOLS[t].models ?? []).map(([re, color]): [Family, RegExp, string] => [t, re, color]));
const PROJECT = ["#8B5CF6", "#EC4899", "#14B8A6", "#EAB308", "#F43F5E", "#06B6D4", "#A855F7", "#84CC16", "#F97316", "#64748B", "#D946EF", "#0EA5E9"];
/** Colours for projects whose own is taken: each 10 or more from every other here (difference below) and readable in both themes. */
const MORE = [
  "#953404", "#138613", "#931589", "#343EB2", "#0BF9F9", "#A18A17", "#CC94CC", "#0673E0", "#0BF996", "#AE6556", "#326748", "#651AF9",
  "#C20563", "#593772", "#25AE19", "#DBA184", "#AE56A6", "#FB74E5", "#469171", "#A6C280", "#6C56AE", "#9E05D1", "#D11605", "#8A8AC7",
];

export function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

/** Mix a hex colour toward white (amount > 0) or black (amount < 0). */
export function shade(hex: string, amount: number): string {
  const n = parseInt(hex.slice(1), 16), t = amount < 0 ? 0 : 255, a = Math.abs(amount);
  const ch = (v: number) => Math.round(v + (t - v) * a).toString(16).padStart(2, "0");
  return `#${ch((n >> 16) & 255)}${ch((n >> 8) & 255)}${ch(n & 255)}`;
}
const lum = (hex: string) => { const n = parseInt(hex.slice(1), 16); return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255; };
export const isHex = (v: unknown): v is string => typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v);

/** Overrides: `family:<id>` recolours a provider and derives its model shades; `model:<id>` sets one model. */
export type ColorOverrides = Record<string, string>;

/** A model's family from its name; only a name no rule knows takes the family of the tool that ran it. */
export function familyOf(model: string, tool?: ToolId): Family {
  // The maker's name first: "gpt-5.3-codex-spark" is OpenAI's, though Spark is a line of Meta's.
  const byName: Family = TOOL_IDS.find((t) => TOOLS[t].family?.test(model)) ?? KNOWN.find(([, re]) => re.test(model))?.[0] ?? "unknown";
  return byName === "unknown" && tool ? tool : byName;
}

/** The fixed shade of a model's line (Opus, Sol), whatever its version; null for a line the table does not know. */
export function lineShade(model: string, family: Family, o: ColorOverrides = {}): string | null {
  const lines = KNOWN.filter(([f]) => f === family), i = lines.findIndex(([, re]) => re.test(model));
  if (i < 0) return null;
  const base = o[`family:${family}`];
  // Steps around a new base keep the lines apart in the same order as the fixed palette.
  return isHex(base) ? shade(base, [-0.3, 0, 0.25, 0.45][i]) : lines[i][2];
}

type Lab = [number, number, number];
const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGamma = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
/** OKLab (Björn Ottosson, 2020): equal distances look about equally different. */
function lab(hex: string): Lab {
  const [r, g, b] = [1, 3, 5].map((i) => toLinear(parseInt(hex.slice(i, i + 2), 16) / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
/** Null when a screen cannot show it. */
function fromLab([L, a, b]: Lab): string | null {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const c = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  return c.some((x) => x < -0.004 || x > 1.004) ? null : `#${c.map((x) => Math.round(255 * toGamma(Math.min(1, Math.max(0, x)))).toString(16).padStart(2, "0")).join("")}`;
}
export const difference = (a: string, b: string) => { const x = lab(a), y = lab(b); return 100 * Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]); };
/** Two shades of one hue closer than this read as the same colour in a legend. */
export const APART = 8;
/** The grey of Other and of what has no name (--s7 in styles.css): no model of a greyish maker may look like it. */
const GREY = { dark: "#596075", light: "#a4aab9" };

/**
 * One shade per model in its provider's hue, given in the order they first appeared, so a new model never moves an old
 * one. A line's first model takes the fixed shade; its later versions take the most vivid step of the hue that stands
 * apart from every shade in use and every fixed one. Once the hue has no step left, the nearest hue that has one.
 */
export function modelShades(models: Iterable<readonly [string, Family]>, o: ColorOverrides, theme: "light" | "dark"): Map<string, string> {
  const out = new Map<string, string>(), used = new Map<Family, string[]>();
  for (const [model, family] of models) {
    let taken = used.get(family);
    if (!taken) used.set(family, (taken = []));
    const own = o[`model:${model}`], line = lineShade(model, family, o), first = line && forTheme(line, theme);
    const auto = first && !taken.includes(first) ? first : freeShade(family, taken, [...used.values()].flat(), o, theme);
    // The automatic shade stays taken under a person's own colour, so recolouring one model moves no other.
    taken.push(auto);
    out.set(model, isHex(own) ? own : auto);
  }
  return out;
}
function freeShade(family: Family, taken: string[], everyShade: string[], o: ColorOverrides, theme: "light" | "dark"): string {
  const base = familyColor(family, o), [, a, b] = lab(base);
  const kept = [...(Math.hypot(a, b) < 0.06 ? [GREY[theme]] : []), ...taken, ...KNOWN.filter(([f]) => f === family).map(([, re, hex]) => forTheme(isHex(o[`family:${family}`]) ? lineShade(re.source, family, o)! : hex, theme))].map(lab);
  const [lo, hi] = theme === "dark" ? [0.48, 0.92] : [0.34, 0.78];
  const gap = (hex: string, from: Lab[]) => { const x = lab(hex); return Math.min(...from.map((k) => 100 * Math.hypot(x[0] - k[0], x[1] - k[1], x[2] - k[2]))); };
  let best = base, far = -1;
  const steps = (a: number, b: number, from: Lab[]) => {
    for (let L = lo; L <= hi; L += 0.04) {
      const hex = fromLab([L, a, b]), d = hex ? gap(hex, from) : -1;
      if (d > far) { far = d; best = hex!; }
    }
  };
  for (const vivid of [1.1, 0.85, 0.55, 0.3]) { steps(a * vivid, b * vivid, kept); if (far >= APART) return best; }
  if (far >= 0.75 * APART) return best;
  // Another hue may be another maker's, so there it stands apart from every shade given and every maker's own colour.
  const all = [...kept, ...everyShade.map(lab), ...[...KNOWN.map(([, , hex]) => hex), ...Object.values(FAMILY_BASE)].map((hex) => lab(forTheme(hex, theme)))];
  far = gap(best, all);
  const hue = Math.atan2(b, a), vivid = Math.max(0.12, Math.hypot(a, b));
  for (const turn of [30, -30, 60, -60, 90, -90, 120, -120, 150, -150, 180]) for (const part of [1, 0.6]) {
    const t = hue + (turn * Math.PI) / 180;
    steps(vivid * part * Math.cos(t), vivid * part * Math.sin(t), all);
    if (far >= APART) return best;
  }
  return best;
}

export const familyColor = (f: Family, o: ColorOverrides = {}) => (isHex(o[`family:${f}`]) ? o[`family:${f}`] : FAMILY_BASE[f]);
export const projectColor = (path: string, o: ColorOverrides = {}) => (isHex(o[`project:${path}`]) ? o[`project:${path}`] : PROJECT[hash(path) % PROJECT.length]);
/**
 * The colour of a project that has just appeared: the one its path picks, else one nobody has, else the one unused the
 * longest. `lastUse` holds when each colour was last used; a project keeps its colour for good.
 */
export function nextProjectColor(path: string, lastUse: ReadonlyMap<string, number>): string {
  const free = [projectColor(path), ...MORE, ...PROJECT].find((c) => !lastUse.has(c));
  return free ?? [...lastUse].reduce((a, b) => (b[1] < a[1] ? b : a))[0];
}

/** On a light background, pale shades are darkened so thin lines and labels stay readable. */
export const forTheme = (hex: string, theme: "light" | "dark") => (theme === "light" && lum(hex) > 0.72 ? shade(hex, -0.28) : hex);
