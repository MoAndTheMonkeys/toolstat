// The short texts of a Limits row: the window's name beside the tool, and the reset countdown on the right.
import type { LimitPace } from "./limit-pace";
import { fmtClock, fmtDayShort } from "./query";
import { commandLine, TOOLS } from "./tool-table";
import { LIMIT_TOOLS, sourceTool, TOOL_NAMES, type AppSnapshot, type LimitSourceId, type LimitReading, type LimitState, type LimitToolId, type LimitWindow, type ToolId, type ToolLimitStatus } from "./types";

const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** The tool's name in a row, without the "Code" every row would repeat: "Claude", "Muse", "Kimi". */
export const shortToolName = (tool: ToolId): string => TOOL_NAMES[tool].replace(/ Code$/, "");

/** The signed-in account a source last reported, as a hash. Only a failed check keeps the earlier answer's account. */
function accountOf(st: ToolLimitStatus | undefined): string | undefined {
  const last = st?.lastAttempt;
  return last ? last.account ?? (last.state.kind === "error" ? st?.lastGood?.account : undefined) : st?.lastGood?.account;
}

/** For each sign-in on this computer whose account is drawn under another sign-in of its tool, that one's name. The first whose latest check answered is drawn, so a failing one never hides a good reading. */
export function sameAccount(snap: Pick<AppSnapshot, "limits" | "toolAccounts">): Map<LimitSourceId, string> {
  const out = new Map<LimitSourceId, string>();
  const groups = new Map<string, AppSnapshot["toolAccounts"]>();
  for (const a of snap.toolAccounts) {
    const hash = accountOf(snap.limits[a.source]), id = `${a.tool}|${hash}`;
    if (hash) groups.set(id, [...(groups.get(id) ?? []), a]);
  }
  for (const group of groups.values()) {
    const drawn = group.find((a) => snap.limits[a.source].lastAttempt?.state.kind === "rows") ?? group[0];
    for (const a of group) if (a !== drawn) out.set(a.source, drawn.name);
  }
  return out;
}

/** Turned off in Settings, Limits: the window alone, or its whole account with `<source>/*`, which also covers windows the account reports later. */
export const limitHidden = (hidden: readonly string[], source: string, id: string): boolean => hidden.includes(`${source}/${id}`) || hidden.includes(`${source}/*`);

/** Turns windows `change` of an account off or on. With every window it reports now (`ids`) off, the whole account is off, so a window it reports later stays off too. */
export function hideWindows(hidden: readonly string[], source: string, ids: readonly string[], change: readonly string[], off: boolean): string[] {
  const own = new Set([`${source}/*`, ...ids.map((i) => `${source}/${i}`)]);
  const offNow = ids.filter((i) => (change.includes(i) ? off : limitHidden(hidden, source, i)));
  return [...hidden.filter((k) => !own.has(k)), ...(offNow.length === ids.length ? [`${source}/*`] : offNow.map((i) => `${source}/${i}`))];
}

export interface LimitLine { source: LimitSourceId; tool: LimitToolId; account?: string }

export const EMPTY = new Set<string | undefined>(["no-limits", "signed-out", "not-found"]);

/**
 * The sources to draw, in tool order, each tool's hub accounts after its own lines. Folder names show only when two or
 * more sign-ins of a tool are drawn. Beside a hub line, a line of this computer whose last check answered with nothing
 * is left out: the tool's sign-in lives on the hub. A tool that isn't installed has no line, unless its limits were read
 * here before. A sign-in another app keeps is drawn only while it has something to show. A source whose every reported window is turned off in `hidden`, by default the Settings rows, one by one
 * or as a whole account, is left out too.
 */
export function limitLines(snap: Pick<AppSnapshot, "limits" | "toolAccounts"> & Partial<Pick<AppSnapshot, "hub" | "settings" | "tools">>, only?: LimitToolId, hidden: string[] = snap.settings?.hiddenLimits ?? []): LimitLine[] {
  const same = sameAccount(snap);
  const off = (s: LimitSourceId) => {
    const st = snap.limits[s]?.lastGood?.state;
    return hidden.includes(`${s}/*`) || (st?.kind === "rows" && st.windows.length > 0 && st.windows.every((w) => limitHidden(hidden, s, w.id)));
  };
  const hub = (snap.hub?.accounts ?? []).filter((a) => snap.limits[a.source]);
  const onHub = new Set<LimitToolId>(hub.map((a) => a.tool));
  const here = snap.toolAccounts.filter(({ source, tool, app }) => {
    const st = snap.limits[source], last = st?.lastAttempt?.state.kind;
    if (!st || same.has(source) || off(source) || ((app || onHub.has(tool)) && EMPTY.has(last))) return false;
    return !!st.lastGood || (last ? last !== "not-found" : !!snap.tools?.[tool]?.found);
  });
  return (only ? [only] : LIMIT_TOOLS).flatMap((tool): LimitLine[] => {
    const own = here.filter((a) => a.tool === tool);
    return [
      ...own.map((a) => ({ source: a.source, tool, ...(own.length > 1 ? { account: a.name } : {}) })),
      ...hub.filter((a) => a.tool === tool && !off(a.source)).map((a) => ({ source: a.source, tool, account: hubName(a.name) })),
    ];
  });
}

export interface LimitSwitch { source: LimitSourceId; name: string | null; windows: { id: string; label: string }[]; status: string | null }

/**
 * Settings' switches: every source the Limits page draws, with or without a reading, and every account turned off as a
 * whole, which nothing else can bring back. Accounts keep their place and name when one is turned off or on.
 */
export function limitSwitches(snap: AppSnapshot): { tool: LimitToolId; lines: LimitSwitch[] }[] {
  const drawn = new Set(limitLines(snap, undefined, []).map((l) => l.source));
  const listed = (a: { source: LimitSourceId }) => drawn.has(a.source) || (snap.settings.hiddenLimits ?? []).includes(`${a.source}/*`);
  const line = (source: LimitSourceId, name: string | null): LimitSwitch => {
    const st = snap.limits[source], good = st?.lastGood?.state;
    const windows = good?.kind === "rows" ? good.windows.map((w) => ({ id: w.id, label: w.label })) : [];
    return { source, name, windows, status: windows.length ? null : readState(st) };
  };
  return LIMIT_TOOLS.flatMap((tool) => {
    const own = snap.toolAccounts.filter((a) => a.tool === tool && listed(a)), hub = snap.hub.accounts.filter((a) => a.tool === tool && listed(a));
    const lines = [...own.map((a) => line(a.source, own.length > 1 ? a.name : null)), ...hub.map((a) => line(a.source, hubName(a.name)))];
    return lines.length ? [{ tool, lines }] : [];
  });
}

/** The last answer of a source in two or three words, as Settings lists it. A source turned off has no status at all. */
export function readState(st: ToolLimitStatus | undefined): string {
  if (!st) return "Turned off";
  if (st.checking) return "Checking…";
  switch (st.lastAttempt?.state.kind) {
    case undefined: return "Not checked yet";
    case "rows": return "Read";
    case "signed-out": return "Signed out";
    case "no-limits": return "No plan limits reported";
    case "not-found": return "Not on this computer";
    case "old-version": return "Needs a newer version";
    case "unrecognised": case "error": return "Couldn't read";
  }
}

const hubName = (name: string): string => (name ? `Hub · ${name}` : "Hub");

/** What a person can do about a source with no reading. `copy` is a command for their own terminal. */
export type Action = { do: "sign-in" | "retry" | "hide"; label: string } | { do: "copy"; label: string; text: string } | { do: "open"; label: string; url: string };

/** The state of a source with no reading in one plain sentence, and what the person can do about it. */
export function nextStep(source: LimitSourceId, state: Exclude<LimitState, { kind: "rows" }>): { text: string; actions: Action[] } {
  const tool = sourceTool(source), { name, login, update, updates, install } = TOOLS[tool], hub = source.startsWith("hub:");
  const retry: Action = { do: "retry", label: "Retry" }, hide: Action = { do: "hide", label: "Hide" };
  switch (state.kind) {
    case "signed-out": return hub ? { text: state.detail, actions: [retry, hide] } : { text: `${name} is signed out.`, actions: [...(login ? [{ do: "sign-in", label: "Sign in" } as const] : []), retry, hide] };
    case "old-version": return { text: [state.detail, update ? "" : updates].filter(Boolean).join(" "), actions: [...(update ? [{ do: "copy", label: "Copy update command", text: commandLine(tool, update) } as const] : []), retry, hide] };
    case "not-found": return { text: `${name} is no longer on this computer.`, actions: [{ do: "open", label: "Install", url: install }, retry, hide] };
    case "no-limits": return { text: state.detail, actions: [retry, hide] };
    case "unrecognised": return { text: `Toolstat can't read this reply yet; a newer Toolstat may. ${state.detail}`, actions: [retry, hide] };
    case "error": return { text: `Couldn't read. ${state.detail.replace(/[^.]$/, "$&.")}`, actions: [retry, hide] };
  }
}

/** An account's name in its small chip: an email without its domain ("Hub · me@example.com" -> "Hub · me"). */
export const chipName = (account: string): string => account.replace(/(\S)@\S+$/, "$1");

/** "Session (5 hours)" -> "5 h", "Weekly, all models" -> "Weekly", "Weekly, Fable" -> "Fable". A scope that has another window in `labels` keeps its "Weekly". */
export function shortLimitLabel(label: string, labels: readonly string[] = []): string {
  if (label === "Weekly, all models") return "Weekly";
  const scope = /^Weekly(, .+)$/.exec(label)?.[1];
  if (scope && !labels.some((l) => l !== label && l.endsWith(scope))) return scope.slice(2);
  if (label === "Usage credits") return "Credits";
  return label.replace("Session (5 hours)", "5 h");
}

/** Why a row names Skydive. No hours: OpenAI says the percent left is no fixed number of minutes, and credits can carry it on past 0%. */
export const SKYDIVE_SHARES = "Skydive has no limit of its own on this plan: where it is available, it uses this one together with Codex and ChatGPT, also while it only listens";

export function countdown(ms: number): string {
  const min = Math.max(1, Math.floor(ms / 60000));
  const d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60), m = min % 60;
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

export interface ResetParts {
  /** The large text: a countdown, "Due" or "–". */
  big: string;
  /** The small line under it: the clock time within a day, else the weekday and date. */
  small: string;
  /** The whole sentence, for the hover. */
  full: string;
}

export function resetParts(w: LimitWindow, now: number): ResetParts {
  const note = w.note ? `${[w.note, w.why].filter(Boolean).join(" · ")}. ` : "";
  if (w.resetsAt == null) {
    const unstarted = w.usedPercent === 0 && w.windowMins === 300;
    return unstarted
      ? { big: "–", small: "not started", full: `${note}Not started: starts with your next message` }
      : { big: "–", small: "", full: `${note}Reset time not reported` };
  }
  const when = `${DAY[new Date(w.resetsAt).getDay()]} ${fmtDayShort(w.resetsAt)}, ${fmtClock(w.resetsAt)}`;
  if (w.resetsAt <= now) return { big: "Due", small: fmtClock(w.resetsAt), full: `${note}Reset due ${when}` };
  const soon = w.resetsAt - now < 24 * 3600e3;
  return { big: countdown(w.resetsAt - now), small: soon ? fmtClock(w.resetsAt) : `${DAY[new Date(w.resetsAt).getDay()]} ${fmtDayShort(w.resetsAt)}`, full: `${note}Resets ${when}` };
}

/** The pace line for a row's details: how fast the window is used since its first reading this period, and whether it lasts. */
export function paceText(p: LimitPace | undefined, now: number): string {
  if (!p) return "";
  const when = (t: number) => `${Math.abs(t - now) >= 24 * 3600e3 ? `${DAY[new Date(t).getDay()]} ${fmtDayShort(t)}, ` : ""}${fmtClock(t)}`;
  const since = `since ${when(p.since)}`;
  if (p.perHour === 0) return `No reported use ${since}`;
  // Providers report whole or rounded percentages, so the rate and the time are approximate.
  const rate = `About ${p.perHour < 1 ? "under 1" : Math.round(p.perHour)}% of this limit an hour ${since}`;
  if (p.fullAt == null) return `${rate}: at this pace it lasts until it resets`;
  const at = Math.round(p.fullAt / 600e3) * 600e3;
  if (p.fullAt <= now) return `${rate}: at that pace it ran out about ${when(at)}`;
  return `${rate}: at this pace it runs out about ${when(at)}${p.beforeReset ? ", before it resets" : ""}`;
}

/** When a reading describes the account: the tool's own time when it reports one, else when Toolstat read it. */
export const readAtOf = (r: LimitReading): number => (r.freshness?.kind === "reported" ? r.freshness.asOf : r.observedAt);

/** The window has reset since this reading was taken, so its percent and amounts describe the window before. */
export const resetSinceRead = (w: LimitWindow, readAt: number, now: number): boolean => w.resetsAt != null && w.resetsAt <= now && readAt < w.resetsAt;
