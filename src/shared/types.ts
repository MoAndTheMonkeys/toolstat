// Data contracts shared by the main process, preload bridge and renderer.
import type { LimitPace } from "./limit-pace";
import { hasLimits, TOOL_IDS, TOOL_NAMES, TOOLS, type HubTool, type LimitToolId, type ToolId } from "./tool-table";
import type { Dashboard } from "./dashboards";

export { DB_TOOLS, hasLimits, LIMIT_TOOLS, TOOL_IDS, TOOL_NAMES } from "./tool-table";
export type { HubTool, LimitToolId, ToolId } from "./tool-table";
/**
 * What one limit check reads: a tool's own sign-in on this computer, the tool pointed at another of its folders as
 * "codex@<folder>", or an account on the person's CLIProxyAPI hub as "hub:<tool>:<the hub's auth index>".
 */
export type LimitSourceId = LimitToolId | `${LimitToolId}@${string}` | `hub:${HubTool}:${string}`;
export const sourceTool = (s: LimitSourceId): LimitToolId => (s.startsWith("hub:") ? s.split(":")[1] : s.split("@")[0]) as LimitToolId;

/** A folder the person allowed Toolstat to read. `kind` says which tool's history reader applies. */
export type FolderKind = ToolId;
export interface DataFolder { path: string; kind: FolderKind; enabled: boolean }
/** One allowed folder's identity: the same path may be allowed for two tools. */
export const folderKey = (f: { kind: FolderKind; path: string }) => `${f.kind}|${f.path}`;
/** A history folder found by scanning: `kind` null holds token records from a tool Toolstat cannot read yet. */
export interface FoundFolder { path: string; kind: FolderKind | null; files: number; newest: number }
/** What a scan for history found under the folder the person picked. */
export interface DiscoverReply { root: string; found: FoundFolder[]; folders: number; complete: boolean }
/** A folder Toolstat knows where to look for, and whether it exists on this computer. */
export interface FolderCandidate { path: string; kind: FolderKind; exists: boolean }

/** The tools whose folders every Toolstat before `seenFolders` (0.5.92 and older) offered. */
export const OFFERED_BEFORE_SEEN: readonly FolderKind[] = TOOL_IDS.filter((t) => !TOOLS[t].late);

/**
 * Saved folders, then each known folder that exists and was never offered. It is ticked when no folder of its tool was
 * offered before, a tool new to this install, and unticked beside folders of a tool the person already chose among.
 * `seen` holds the folders offered so far, as `folderKey`; a folder offered once is never added again, so one the person
 * removed stays removed. `alsoOffered` names tools offered before the record was kept.
 */
export function withKnownFolders(saved: DataFolder[], candidates: FolderCandidate[], seen: readonly string[], alsoOffered: readonly FolderKind[] = []): { folders: DataFolder[]; seen: string[] } {
  const was = new Set([...seen, ...saved.map(folderKey)]);
  const kinds = new Set<string>([...alsoOffered, ...[...was].map((k) => k.slice(0, k.indexOf("|")))]);
  const fresh = candidates.filter((c) => c.exists && !was.has(folderKey(c))).map((c) => ({ path: c.path, kind: c.kind, enabled: !kinds.has(c.kind) }));
  return { folders: [...saved, ...fresh], seen: [...was, ...fresh.map(folderKey)] };
}

/**
 * One model response, normalized. Token categories never overlap:
 * input (uncached) + cacheRead + cacheWrite + output = total.
 */
export interface UsageRecord {
  /** Epoch milliseconds. */
  ts: number;
  tool: ToolId;
  /** Model id as recorded; "unknown" when the record names none. */
  model: string;
  /** Working folder recorded with the usage; null when none was recorded. */
  project: string | null;
  input: number;
  /** null when the record does not report cache reads. */
  cacheRead: number | null;
  /** null when the tool's record format does not report cache writes. */
  cacheWrite: number | null;
  /** Part of cacheWrite written with a one-hour lifetime (priced separately). */
  cacheWrite1h: number;
  output: number;
  /**
   * The record gives total input without saying how much was cached, so `input` holds that total and
   * the uncached part is unknown: input and cost are not reported for it; the token total still is.
   */
  inputUnsplit?: boolean;
}

export type TokenType = "input" | "cacheRead" | "cacheWrite" | "output";

/** USD per token. null = no public price for that category. */
export interface ModelPrice {
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  cacheWrite1h: number | null;
  /** Prices for a request whose prompt (input, cache reads and cache writes) passes `at` tokens; a missing one is unpriced. */
  above?: { at: number; input: number | null; output: number | null; cacheRead: number | null; cacheWrite: number | null; cacheWrite1h?: number | null; atSizeUnknown?: true };
}

export interface PriceTable {
  /** ISO date the price list was fetched. */
  fetchedAt: string;
  /** Exact fetch time for live and saved lists. */
  fetchedAtIso?: string;
  source: "live" | "saved" | "bundled";
  /** The `PICK_VERSION` that picked a fetched list. */
  pick?: number;
  /** Last failed refresh, if the newest attempt failed. */
  lastError: string | null;
  models: Record<string, ModelPrice>;
}

export interface ToolInfo {
  tool: ToolId;
  found: boolean;
  path: string | null;
  /** Null until Start, when its files are only known to exist, and when the tool gave none. */
  version: string | null;
}

export interface HistoryStatus {
  scanning: boolean;
  filesTotal: number;
  filesDone: number;
  /** Earliest record per tool, epoch ms; null when the tool has no history. */
  earliest: Record<ToolId, number | null>;
  /** True once every history file has been read at least once. */
  complete: boolean;
  lastScanAt: number | null;
  skippedLines: number;
  errors: string[];
  /** Responses found in each allowed folder by the last full read, by `folderKey`. */
  perFolder: Record<string, number>;
  /** How each tool's newest history read, by tool; a tool with no history read yet is absent. */
  health: Partial<Record<ToolId, ReadHealth>>;
}

/** Why a tool's records no longer read: names and counts only, never a value from a record. */
export type FormatChange =
  | { kind: "skipped"; skipped: number; lines: number }
  | { kind: "unknown"; types: string[] }
  | DbError
  | { kind: "limits"; fields: string[] };

/** A database read that failed: on a missing table or column, or for any other reason (locked, damaged, not a database). */
export type DbError = { kind: "schema"; missing: string } | { kind: "unreadable" };

/** One tool's newest history files as read: lines (a database: rows), the ones skipped, and discriminators not known. */
export interface ReadHealth {
  lines: number;
  skipped: number;
  unknown: Record<string, number>;
  dbError: DbError | null;
  /** The tool version the newest records name, where the format records one. */
  version: string | null;
  changed: FormatChange | null;
}

/** One tool's format health, from its history and its last limits reply. */
export interface SourceHealth {
  tool: ToolId;
  version: string | null;
  history: ReadHealth | null;
  /** The last limits reply's kind, with its field names when it was unrecognised. */
  limits: { kind: LimitState["kind"]; fields: string[]; version: string | null } | null;
  changed: FormatChange | null;
}

export function sourceHealth(history: HistoryStatus, tools: Record<ToolId, ToolInfo | null>, limits: Record<LimitSourceId, ToolLimitStatus>): SourceHealth[] {
  return TOOL_IDS.map((tool) => {
    const h = history.health?.[tool] ?? null;
    const replies = Object.values(limits).filter((s) => s.tool === tool && s.lastAttempt), own = hasLimits(tool) ? limits[tool] : undefined;
    const last = replies.find((s) => s.lastAttempt!.state.kind === "unrecognised")?.lastAttempt ?? own?.lastAttempt ?? null;
    const lim = last ? { kind: last.state.kind, fields: last.fields ?? [], version: last.toolVersion } : null;
    const changed = h?.changed ?? (lim?.kind === "unrecognised" ? { kind: "limits" as const, fields: lim.fields } : null);
    const version = (changed?.kind === "limits" ? lim?.version : h?.version) ?? tools[tool]?.version ?? null;
    return { tool, version, history: h, limits: lim, changed };
  });
}

/** What Settings says about a changed format. */
export function formatChangedText(s: SourceHealth): string {
  const who = `${TOOL_NAMES[s.tool]}${s.version ? ` ${s.version}` : ""}`;
  if (s.changed?.kind === "unreadable") return `Toolstat couldn't read ${who}'s database. Your earlier usage is safe.`;
  const what = s.changed?.kind === "limits" ? "answers its limits in a format" : "writes a format";
  return `${who} ${what} this Toolstat can't read yet. Your earlier usage is safe. Check for an update.`;
}

export interface LimitWindow {
  id: string;
  label: string;
  /** Percent of the window used, 0..100. null when not reported. */
  usedPercent: number | null;
  /** Epoch ms; null when not reported. */
  resetsAt: number | null;
  windowMins: number | null;
  /** Amounts the tool reported for a money limit, shown beside the reset ("$250.00 of $250.00 used"). */
  note?: string;
  /** Why the tool reports this limit off, in plain words, for the hover ("out of credits"). */
  why?: string;
  /** OpenAI's Skydive draws on this window too. */
  skydive?: true;
  /** How fast the window is being used, from readings saved on this computer; added for the page, never saved. */
  pace?: LimitPace;
}

export type LimitState =
  | { kind: "rows"; windows: LimitWindow[] }
  | { kind: "not-found" }
  | { kind: "signed-out"; detail: string }
  | { kind: "no-limits"; detail: string; transient?: true }
  | { kind: "old-version"; detail: string }
  | { kind: "unrecognised"; detail: string }
  | { kind: "error"; detail: string };

/**
 * What a tool's own output says about how old its limit data is. "unknown": the output carries no source
 * time and no cache indicator, so a successful read says nothing about whether the data is fresh.
 */
export type LimitFreshness = { kind: "unknown" } | { kind: "reported"; asOf: number };

export interface LimitReading {
  tool: LimitToolId;
  state: LimitState;
  /** When Toolstat read this from the tool. Not the age of the data behind it; see `freshness`. */
  observedAt: number;
  /** Absent in readings saved by 0.1.3 and earlier; treated as unknown. */
  freshness?: LimitFreshness;
  toolVersion: string | null;
  /** A hash of the signed-in account, so one account read from two folders is shown once. */
  account?: string;
  /** Claude Code's Main reading, taken from its default sign-in. Older builds took Main from an inherited folder. */
  defaultSignIn?: true;
  /** An unrecognised reply's field names, never its values. */
  fields?: string[];
}

export interface ToolLimitStatus {
  tool: LimitToolId;
  source: LimitSourceId;
  /** Latest reading that returned windows; kept while later attempts fail. */
  lastGood: LimitReading | null;
  /** Latest attempt of any outcome. */
  lastAttempt: LimitReading | null;
  checking: boolean;
  nextCheckAt: number | null;
  consecutiveFailures: number;
}

export type ThemePref = "system" | "light" | "dark";
export const resolveTheme = (pref: ThemePref, systemDark: boolean): "light" | "dark" => (pref === "system" ? (systemDark ? "dark" : "light") : pref);
export const INTERVAL_PRESETS = [5, 15, 30, 60] as const;

export interface Settings {
  theme: ThemePref;
  limitIntervalMin: number;
  /** Folders the person allowed; null until they finish the first-run choice, and nothing is read before. */
  folders: DataFolder[] | null;
  /** Appearance (0.4): page background, spacing, motion and colour overrides (see shared/colors.ts). */
  background: Background;
  density: "comfortable" | "compact";
  motion: "system" | "full" | "reduced";
  colors: Record<string, string>;
  /** Start Toolstat when the person signs in to the computer. */
  startAtLogin: boolean;
  /** Read known icon files (favicon, app icon) inside recorded project folders, for project icons. */
  projectIcons: boolean;
  /** The page open last: "limits", "settings" or a dashboard id. Opened again on the next launch. */
  lastPage: string | null;
  /** Limit rows the person turned off in Settings, as "tool/windowId". */
  hiddenLimits: string[];
  /** Every folder offered to the person so far, as `folderKey`: each known folder is added once, so a removed one stays removed. */
  seenFolders?: string[];
  /** The CLIProxyAPI hub limits are also read through, as an origin; set only by connecting to it in Settings. */
  hubUrl: string | null;
}

export type Background = "solid" | "gradient" | "aurora";
export const DEFAULT_SETTINGS: Settings = {
  theme: "system", limitIntervalMin: 5, folders: null,
  background: "gradient", density: "comfortable", motion: "system", colors: {}, startAtLogin: false, projectIcons: true, lastPage: null, hiddenLimits: [], hubUrl: null,
};
/**
 * The appearance and window fields of a settings change from the page, checked; anything malformed is
 * dropped. Folders, theme and interval are checked by the main process, which owns their side effects.
 */
export function cleanLookPatch(p: Partial<Settings>): Partial<Settings> {
  const out: Partial<Settings> = {};
  if (["solid", "gradient", "aurora"].includes(p.background as string)) out.background = p.background;
  if (["comfortable", "compact"].includes(p.density as string)) out.density = p.density;
  if (["system", "full", "reduced"].includes(p.motion as string)) out.motion = p.motion;
  for (const k of ["startAtLogin", "projectIcons"] as const) if (typeof p[k] === "boolean") out[k] = p[k];
  if (p.lastPage === null || (typeof p.lastPage === "string" && p.lastPage.length <= 80)) out.lastPage = p.lastPage;
  if (Array.isArray(p.hiddenLimits)) out.hiddenLimits = p.hiddenLimits.filter((k) => typeof k === "string" && k.length <= 120).slice(0, 100);
  if (p.colors && typeof p.colors === "object") {
    out.colors = Object.fromEntries(Object.entries(p.colors).filter(([k, v]) => k.length <= 2100 && /^(family|model|project):/.test(k) && typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v)).slice(0, 200));
  }
  return out;
}

// ---------------------------------------------------------------- Ranges

/** Dashboard widget ranges: the rolling ones plus calendar today, this week and this month (0.4). */
export type DashRange = "24h" | "7d" | "30d" | "90d" | "today" | "week" | "month";
export type Interval = "hour" | "day" | "week";
export type Dim = "tool" | "model" | "project";

// ---------------------------------------------------------------- Bridge

export interface AppSnapshot {
  records: UsageRecord[];
  history: HistoryStatus;
  prices: PriceTable;
  limits: Record<LimitSourceId, ToolLimitStatus>;
  /** Every sign-in on this computer whose limits can be read, each tool's default one first. */
  toolAccounts: ToolAccount[];
  tools: Record<ToolId, ToolInfo | null>;
  settings: Settings;
  dashboards: Dashboard[];
  fullScreen: boolean;
  /** Where each tool's data usually lives on this computer, for the first-run folder choice. */
  folderCandidates: FolderCandidate[];
  /** The CLIProxyAPI hub and the accounts it lists; its management key never reaches the renderer. */
  hub: HubState;
  /** Verified Git worktree folder -> repository folder, for project names. */
  projectRepos: Record<string, string>;
  appVersion: string;
  update: UpdateState;
  /** Set only in an explicitly simulated test mode; normal startup is null. */
  simulation: string | null;
}

/** A newer Toolstat: `ready` waits for the person to press Update. */
export interface UpdateState {
  phase: "idle" | "ready" | "downloading" | "installing";
  version: string | null;
  /** The first line of what is new. */
  note: string;
  page: string;
  percent: number;
  checkedAt: number | null;
  /** Why the last check or install did not work. */
  problem: string | null;
}

export const NO_UPDATE: UpdateState = { phase: "idle", version: null, note: "", page: "", percent: 0, checkedAt: null, problem: null };

/** A tool's own folder read for limits, named after the folder: ".claude" is Main, ".claude-second" is Second. */
export interface ToolAccount { source: LimitSourceId; tool: LimitToolId; dir: string; name: string; /** The folder the tool's own variable names, such as CODEX_HOME. */ fromEnv?: true; /** Another app, such as Orca, keeps this folder and its sign-in. */ app?: true }

/** An account the hub lists. `name`: the hub's label, else the email, else its id. */
export interface HubAccount { source: LimitSourceId; tool: HubTool; name: string }
export interface HubState { url: string | null; keyLast4: string | null; accounts: HubAccount[]; checkedAt: number | null; error: string | null }
export type SaveHubResult = { ok: true; accounts: number } | { ok: false; reason: string };

export type RefreshResult = { started: boolean; reason?: string; retryInMs?: number };

/** What a live read changed, response by response, by response key. */
export interface RecordChange { added: [string, UsageRecord][]; changed: [string, UsageRecord][]; removed: string[] }

/**
 * What crosses IPC and the preload bridge. The whole history travels as two JSON strings, the records in time order
 * and their response keys: structured-cloning tens of thousands of record objects, then copying them again across the
 * context bridge, blocked the window for up to 0.7 s per update on a large history. A live read sends only its
 * change. The page decodes both (app-state.ts, fromWire).
 */
export type WirePatch = Omit<Partial<AppSnapshot>, "records"> & { recordsJson?: string; keysJson?: string; change?: RecordChange };
export type WireSnapshot = Omit<AppSnapshot, "records"> & WirePatch & { recordsJson: string; keysJson: string };

/** Responses a history read added, changed in place or removed, compared by response identity. */
export interface HistoryChange { added: number; changed: number; removed: number }
/** A finished manual history read: what that read changed, the files it couldn't read, and the responses held afterwards. */
export interface RescanResult { status: HistoryStatus; records: number; change: HistoryChange; errors: string[]; saveError?: string }

export interface ToolstatApi {
  getSnapshot(): Promise<WireSnapshot>;
  refreshLimits(source?: LimitSourceId): Promise<Record<LimitSourceId, RefreshResult>>;
  /** Finds the tools again and reads new history; resolves once that read (not an earlier one) has finished. */
  rescan(): Promise<RescanResult>;
  setSettings(patch: Partial<Settings>): Promise<Settings>;
  saveDashboards(dashboards: Dashboard[]): Promise<void>;
  /** Toggle full screen, or set it. */
  setFullScreen(on?: boolean): Promise<void>;
  /** Data URLs of project icons found in the project folders; null where none. */
  projectIcons(paths: string[]): Promise<Record<string, string | null>>;
  openLogs(): Promise<string>;
  /** Copies a diagnostics summary with the newest log lines to the clipboard and returns it. */
  copyDiagnostics(): Promise<string>;
  log(level: "info" | "warn" | "error", event: string, data?: Record<string, unknown>): void;
  /** Opens the system folder picker; null when the person cancels. `kind` is a guess from the folder's files. */
  /** Pick a folder or drive and find the history folders under it; null when the picker was closed. */
  pickFolder(): Promise<DiscoverReply | null>;
  cancelDiscover(): void;
  onDiscoverProgress(cb: (p: { folders: number; found: number }) => void): () => void;
  /** Opens a terminal on the tool's own sign-in command, then rechecks the source until it is signed in. */
  signIn(source: LimitSourceId): Promise<{ ok: boolean }>;
  /** Connect to a CLIProxyAPI hub: nothing is stored unless the hub lists its accounts with this key. */
  saveHub(url: string, key: string, requestId: string): Promise<SaveHubResult>;
  /** Abandon a connect still being checked: its key is never stored. */
  cancelHub(requestId: string): Promise<void>;
  removeHub(): Promise<void>;
  checkUpdate(): Promise<UpdateState>;
  /** Downloads and installs the update found, then opens Toolstat again. */
  installUpdate(): Promise<void>;
  onUpdate(cb: (patch: WirePatch) => void): () => void;
}
