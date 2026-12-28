import { app, BrowserWindow, clipboard, crashReporter, dialog, ipcMain, Menu, nativeTheme, net, powerMonitor, safeStorage, screen, session, shell } from "electron";
import { installKey, KeyStore } from "./accounts/keystore";
import { isAbsolute, join } from "node:path";
import {
  cleanLookPatch,
  DEFAULT_SETTINGS,
  INTERVAL_PRESETS,
  TOOL_IDS,
  sourceTool,
  type LimitSourceId,
  type AppSnapshot,
  type WireSnapshot,
  type LimitReading,
  type DataFolder,
  type DiscoverReply,
  type FolderKind,
  type HistoryStatus,
  type RescanResult,
  type Settings,
  type ToolId,
  type ToolInfo,
  sourceHealth,
  folderKey,
  withKnownFolders,
} from "@shared/types";
import { hasLimits, TOOLS } from "@shared/tool-table";
import { ProjectRepos } from "./history/repos";
import { openHistory } from "./history/db";
import { HistoryService, sourcesFor } from "./history/service";
import { setLinuxAutostart } from "./autostart";
import { dataName, FORMER_LOGIN_ITEM, removeFormerAutostart } from "./former-name";
import { withoutOldMain } from "./limits/claude";
import { limitSources, limitsToSave, parseHubUrl, savedHubEntries } from "./limits/hub";
import { HubConnection } from "./limits/hub-connection";
import { Poller } from "./limits/poller";
import { limitReader } from "./limits/read";
import { ARCHIVE, Prices } from "./prices";
import { JsonStore } from "./store";
import { worktreeRepos } from "./git-worktrees";
import { cleanDashboards, loadDashboards, type Dashboard } from "@shared/dashboards";
import { projectIcon } from "./icons";
import { Log } from "./log";
import { quitWhenSettled } from "./quit";
import { discover } from "./discover";
import { LimitHistory } from "./limits/history";
import { openSignIn } from "./sign-in";
import { defaultHome, envFolders, findTool, folderCandidates, foldersAtStart, home, madeUpHome, mayLookIn, seenTool, signInFiles, testDataDir, toolAccounts, withEnvFolders } from "./tools";
import { installKind, openAfterExit, Updater } from "./update";
import { readUserEnv } from "./user-env";
import { toWire, type Keyed, type Patch } from "@shared/wire";

// Test hook: a separate data folder (and single-instance lock), so a build can run beside the installed app.
const testDir = testDataDir(), name = testDir ? "Toolstat" : dataName(app.getPath("appData"));
// Electron names the keyring entry after the app's name at start; once ready, the app goes by its own (whenReady below).
app.setName(name);
app.setPath("userData", testDir ?? join(app.getPath("appData"), name));
// Exit, not quit: quit lets this module run on, and a second launch must not open the history the first one holds.
if (!app.requestSingleInstanceLock()) app.exit(0);

const dataDir = app.getPath("userData");
const t0 = performance.now();
// Local diagnostics only: logs and crash dumps stay in the data folder, nothing is uploaded.
const log = new Log(join(dataDir, "logs"));
const store = new JsonStore(dataDir, log, [ARCHIVE]);
crashReporter.start({ uploadToServer: false });
log.write("info", "start", { version: app.getVersion(), electron: process.versions.electron, platform: process.platform, arch: process.arch });
process.on("uncaughtException", (e) => log.write("error", "uncaught", { error: e.stack ?? String(e) }));
process.on("unhandledRejection", (e) => log.write("error", "unhandled-rejection", { error: e instanceof Error ? e.stack ?? e.message : String(e) }));
app.on("render-process-gone", (_e, _w, d) => log.write("error", "renderer-gone", { reason: d.reason, exitCode: d.exitCode }));
app.on("child-process-gone", (_e, d) => log.write(d.reason === "clean-exit" ? "info" : "error", "child-gone", { type: d.type, reason: d.reason, exitCode: d.exitCode }));
const bundledPrices = app.isPackaged ? join(process.resourcesPath, "prices-bundled.json") : join(__dirname, "../../resources/prices-bundled.json");

// Test hooks: point a tool at a stand-in executable. Shown in the window whenever used.
const toolOverride: Partial<Record<ToolId, string>> = madeUpHome() ? {} : { claude: process.env.TOOLSTAT_CLAUDE_PATH, codex: process.env.TOOLSTAT_CODEX_PATH };
const simulation = toolOverride.claude || toolOverride.codex ? `Test tool paths in use: ${Object.entries(toolOverride).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join(", ")}` : null;

const isSettings = (v: unknown): v is Settings => !!v && typeof v === "object";
const KINDS: FolderKind[] = TOOL_IDS;
/** Folder choices from disk or the page: absolute paths of a known kind, no duplicates. null stays null (not chosen yet). */
function cleanFolders(v: unknown): DataFolder[] | null {
  if (!Array.isArray(v)) return null;
  const seen = new Set<string>();
  return v.filter((f): f is DataFolder => !!f && typeof f.path === "string" && isAbsolute(f.path) && mayLookIn(f.path) && KINDS.includes(f.kind) && !seen.has(f.kind + f.path) && !!seen.add(f.kind + f.path))
    .slice(0, 50).map((f) => ({ path: f.path, kind: f.kind, enabled: !!f.enabled }));
}
const strings = (v: unknown): string[] | null => (Array.isArray(v) ? v.filter((a): a is string => typeof a === "string") : null);
// 0.5.92 and older kept the CLAUDE_CONFIG_DIR folders it had ticked as `addedFolders`; `seenFolders` holds them now.
const { addedFolders, ...loaded } = store.read<Settings & { addedFolders?: unknown }>("settings.json", DEFAULT_SETTINGS, isSettings);
let settings: Settings = { ...DEFAULT_SETTINGS, ...loaded };
if (!INTERVAL_PRESETS.includes(settings.limitIntervalMin as (typeof INTERVAL_PRESETS)[number])) settings.limitIntervalMin = DEFAULT_SETTINGS.limitIntervalMin;
if (!["system", "light", "dark"].includes(settings.theme)) settings.theme = "system";
/** The folders of a tool that only a newer Toolstat reads, for a person who went back a version: kept in the file as they are. */
const later = Array.isArray(settings.folders) ? settings.folders.filter((f) => typeof f?.kind === "string" && !KINDS.includes(f.kind)).slice(0, 50) : [];
const saveSettings = (s: Settings) => store.write("settings.json", s.folders ? { ...s, folders: [...s.folders, ...later] } : s);
settings.folders = cleanFolders(settings.folders);
settings.seenFolders = strings(settings.seenFolders) ?? undefined;
// Folders are chosen at first run, where a folder that a tool's own variable names is offered ticked; later it is ticked here, once.
// A tool that is new to this install, such as one a newer Toolstat reads, is read from its first start.
if (settings.folders) {
  const start = foldersAtStart(settings.folders, settings.seenFolders ?? null, strings(addedFolders) ?? [], folderCandidates(), envFolders());
  const folders = cleanFolders(start.folders)!;
  if (addedFolders !== undefined || JSON.stringify([folders, start.seen]) !== JSON.stringify([settings.folders, settings.seenFolders])) {
    settings = { ...settings, folders, seenFolders: start.seen };
    void saveSettings(settings).catch(() => { /* ticked for this run */ });
  }
}
// Appearance and window fields from an older or damaged file fall back to their defaults one by one.
{
  const clean = cleanLookPatch(settings);
  for (const k of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
    if (k === "theme" || k === "limitIntervalMin" || k === "folders" || k === "hubUrl") continue;
    (settings as unknown as Record<string, unknown>)[k] = k in clean ? clean[k] : DEFAULT_SETTINGS[k];
  }
}
settings.hubUrl = parseHubUrl(settings.hubUrl);
// Saved views from 0.2 stay in views.json untouched (a rollback can still read them); 0.3 uses dashboards.
let dashboards: Dashboard[] = loadDashboards(store.read<unknown[]>("dashboards.json", [], Array.isArray));
// The newest dashboards write, awaited before quitting so the last change is on disk.
let dashWrite: Promise<unknown> = Promise.resolve();

let win: BrowserWindow | null = null;
const send = (patch: Patch) => { if (win && !win.isDestroyed()) win.webContents.send("app:update", toWire(patch)); };

/** Before Start only file names are looked at, so a tool shows as found with no version: nothing is run. */
const tools = Object.fromEntries(TOOL_IDS.map((t) => [t, settings.folders ? null : seenTool(t)])) as Record<ToolId, ToolInfo | null>;
let toolsReady: Promise<void> | null = null;

function discoverTools(ids = TOOL_IDS): Promise<void> {
  toolsReady = (async () => {
    // Neither a shell nor a tool that this computer cannot start may keep the others from being read.
    await readUserEnv().catch((e: Error) => log.write("warn", "user-env", { error: e.message }));
    await offerNewFolders();
    // The variables just read can name another folder as a tool's own.
    readSignIns();
    await Promise.all(ids.map(async (t) => {
      const info = await findTool(t).catch((e: Error) => { log.write("warn", "tool-version", { tool: t, error: e.message }); return seenTool(t); });
      if (toolOverride[t]) Object.assign(info, { found: true, path: toolOverride[t] });
      tools[t] = info;
    }));
    send({ tools });
  })();
  return toolsReady;
}

/** Only folders the person allowed are read; before the first-run choice, none. */
let scanStarted = 0;
let nudgeLimit = (_tool: ToolId) => {};
// Each patch redraws the page: a read's progress goes at most every 250 ms, and its result carries its status.
let statusSoon: ReturnType<typeof setTimeout> | undefined, statusLatest: HistoryStatus, firstReadDone = false;
const history = new HistoryService(openHistory(dataDir, log), () => settings.folders && sourcesFor(settings.folders), (change, status) => {
  if (change) { clearTimeout(statusSoon); statusSoon = undefined; send({ change, history: status }); }
  else { statusLatest = status; statusSoon ??= setTimeout(() => { statusSoon = undefined; send({ history: statusLatest }); }, 250); }
  if (status.scanning && !scanStarted) scanStarted = performance.now();
  if (!status.scanning && scanStarted) {
    const ms = Math.round(performance.now() - scanStarted);
    scanStarted = 0;
    if (!firstReadDone || status.errors.length || ms > 2000) log.write(status.errors.length ? "warn" : "info", "history-read", { ms, files: status.filesTotal, records: history.count, changed: !!change, errors: status.errors.slice(0, 3), skippedLines: status.skippedLines });
  }
  if (change && firstReadDone) for (const tool of new Set(change.added.map(([, r]) => r.tool))) nudgeLimit(tool);
  if (status.complete && (change || !firstReadDone)) { void projectRepos.update(firstReadDone ? change! : undefined); firstReadDone = true; }
}, () => inUse());
/** Chromium's network, which knows the system's proxy and certificates where Node's own does not. A request names the app alone, not this computer, and carries no cookie. */
const web = ((url: string, init?: RequestInit) => net.fetch(url, { ...init, credentials: "omit", headers: { ...init?.headers, "user-agent": "Toolstat", "accept-language": "*" } })) as typeof fetch;
const installed = app.isPackaged ? installKind(process.platform, process.execPath, process.env) : null;
/** Opens the app again once this run has ended. */
function openAgain(): void {
  if (installed !== "appimage") return app.relaunch();
  openAfterExit(process.pid, process.env.APPIMAGE!, process.argv.slice(1)).catch((e: Error) => log.write("warn", "open-again", { error: e.message }));
}
const updater = new Updater({
  current: app.getVersion(), kind: installed, exe: process.execPath, appImage: process.env.APPIMAGE,
  dir: join(dataDir, "update"), feed: process.env.TOOLSTAT_UPDATE_FEED, fetch: web,
  pending: { read: () => store.read<string | null>("update.json", null, (v): v is string | null => v === null || typeof v === "string"), write: (v) => store.write("update.json", v) },
  onChange: (update) => send({ update }),
  quit: (relaunch) => { if (relaunch) openAgain(); app.quit(); },
  log: (level, event, data) => log.write(level, event, data),
});
const projectRepos = new ProjectRepos(worktreeRepos, () => history.projects(), (repos) => send({ projectRepos: repos }));
const prices = new Prices(store, bundledPrices, web);

const limitHistory = new LimitHistory(store);
/** A reading this version can show; another version may have saved others, which the page would fail on. */
const isReading = (r: LimitReading | null | undefined) => r === null || (typeof r?.observedAt === "number" && !!r.state && (r.state.kind !== "rows" || (Array.isArray(r.state.windows) && r.state.windows.every((w) => typeof w?.id === "string" && typeof w.label === "string"))));
type SavedLimits = Partial<Record<LimitSourceId, LimitReading | null>>;
const savedLimits: SavedLimits = Object.fromEntries(Object.entries(store.read<SavedLimits>("limits.json", {}, (v): v is SavedLimits => !!v && typeof v === "object")).filter(([, r]) => isReading(r)));
/** Each source's last good reading, a hidden one's too: its account tells a second folder on the same account. */
const readings = withoutOldMain(savedLimits);
let signIns = toolAccounts(settings.folders ?? []);
let accountKey: Buffer | null = null;
const hashKey = () => (accountKey ??= installKey(join(dataDir, "account-key"), (error) => log.write("warn", "account-key", { error })));
const hub = new HubConnection({
  keys: new KeyStore(store, safeStorage), url: () => settings.hubUrl, saved: Object.keys(savedLimits), hashKey, log,
  setUrl: (hubUrl) => {
    const run = settingsQueue.then(async () => {
      const next = { ...settings, hubUrl };
      await saveSettings(next);
      settings = next;
      send({ settings });
    });
    settingsQueue = run.catch(() => {});
    return run;
  },
  onChange: (accounts) => { if (accounts) poller.setSources(sources()); send({ hub: hub.state() }); },
});
/** Nothing is asked before Start. */
const sources = (): LimitSourceId[] => (settings.folders ? limitSources(signIns.map((a) => a.source), hub.entries, settings.hiddenLimits, (s) => readings[s]?.account) : []);
/** The folder a source reads when it is not its tool's default. */
const homeFor = (source: LimitSourceId) => signIns.find((a) => a.source === source && a.dir !== defaultHome(a.tool))?.dir;
function readSignIns(): void {
  signIns = toolAccounts(settings.folders ?? []);
  send({ toolAccounts: signIns });
  poller.setSources(sources());
}
const poller = new Poller({
  tools: sources(),
  intervalMin: () => settings.limitIntervalMin,
  initial: readings,
  read: limitReader({
    hub, ready: () => toolsReady, wanted: (source) => sources().includes(source), tool: (t) => tools[t], home: homeFor,
    dataDir, appVersion: app.getVersion(), hashKey, log,
  }),
  onChange: (limits, save) => {
    for (const s of Object.values(limits)) if (s.lastGood) readings[s.source] = s.lastGood;
    // This reading named the account of one the person hid.
    if (Object.keys(limits).some((s) => !sources().includes(s as LimitSourceId))) return poller.setSources(sources());
    if (save) limitHistory.record(limits);
    send({ limits: limitHistory.withPace(limits) });
    if (save) store.write("limits.json", limitsToSave(limits, readings, (s) => signIns.some((a) => a.source === s) || hub.entries.some((a) => a.source === s) || (hub.unlisted && savedHubEntries([s]).length > 0))).catch(() => { /* readings stay in memory */ });
  },
});

nudgeLimit = (tool) => poller.toolUsed(tool);

function snapshot(): Omit<AppSnapshot, "records"> & { keyed: Keyed } {
  return { keyed: history.merged(), history: history.status, prices: prices.table, limits: limitHistory.withPace(poller.snapshot()), toolAccounts: signIns, tools, settings, dashboards, folderCandidates: folderCandidates(), projectRepos: projectRepos.repos, hub: hub.state(), appVersion: app.getVersion(), update: updater.state, simulation, fullScreen: !!win?.isFullScreen() };
}

function applyTheme() {
  nativeTheme.themeSource = settings.theme;
}

interface WinState { x?: number; y?: number; width: number; height: number; maximized: boolean; fullScreen: boolean }
/** The window's last size and place, used only when it still lies on a connected display. */
function savedWindow(): WinState {
  const def: WinState = { width: 1320, height: 900, maximized: false, fullScreen: false };
  const v = store.read<WinState>("window.json", def, (x): x is WinState => !!x && typeof x === "object" && typeof (x as WinState).width === "number" && typeof (x as WinState).height === "number");
  const w = { ...def, ...v, width: Math.max(420, Math.min(10000, v.width)), height: Math.max(480, Math.min(10000, v.height)) };
  if (typeof w.x !== "number" || typeof w.y !== "number") return { ...w, x: undefined, y: undefined };
  const area = screen.getDisplayMatching({ x: w.x, y: w.y, width: w.width, height: w.height }).workArea;
  const visible = w.x < area.x + area.width - 80 && w.x + w.width > area.x + 80 && w.y >= area.y - 20 && w.y < area.y + area.height - 80;
  return visible ? w : { ...w, x: undefined, y: undefined };
}

/**
 * Windows calls a window opened behind another program's focused, and sends no blur for it (Electron 44.9, two apps
 * started from a shell both said so). Focus counts from the window's first click, key press or blur.
 */
let touched = false;
/** With no key or mouse on the whole computer for this long, a focused window has nobody in front of it. */
const AWAY_S = 10 * 60;
const inUse = () => touched && !!win?.isFocused() && powerMonitor.getSystemIdleTime() < AWAY_S;
const lookNow = () => poller.look({ focused: inUse() });

function createWindow(): void {
  const ws = savedWindow();
  win = new BrowserWindow({
    // Shown at once on the theme's background. A hidden window waiting for "ready-to-show" sometimes never
    // appeared on a native Wayland session: the page loaded but the event never came.
    x: ws.x, y: ws.y, width: ws.width, height: ws.height, minWidth: 420, minHeight: 480, show: true, title: `Toolstat ${app.getVersion()}`,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#0b0c10" : "#f6f6f8",
    autoHideMenuBar: true,
    icon: app.isPackaged ? join(process.resourcesPath, "icon.png") : join(__dirname, "../../build/icon.png"),
    webPreferences: { preload: join(__dirname, "../preload/index.js"), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
  });
  if (ws.maximized) win.maximize();
  if (ws.fullScreen) win.setFullScreen(true);
  win.on("page-title-updated", (e) => e.preventDefault());
  win.on("focus", () => { if (reading) void history.poll(); });
  touched = false;
  win.on("focus", lookNow);
  win.on("blur", () => { touched = true; poller.look({ focused: false }); });
  win.webContents.on("input-event", (_e, i) => { if (!touched && (i.type === "mouseDown" || i.type === "rawKeyDown")) { touched = true; lookNow(); } });
  win.on("closed", () => { win = null; poller.look({ focused: false }); });
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const saveWindow = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (!win || win.isDestroyed()) return;
      const b = win.getNormalBounds();
      void store.write("window.json", { ...b, maximized: win.isMaximized(), fullScreen: win.isFullScreen() } satisfies WinState).catch(() => {});
    }, 500);
  };
  win.on("resize", saveWindow); win.on("move", saveWindow); win.on("maximize", saveWindow); win.on("unmaximize", saveWindow);
  win.on("enter-full-screen", () => { send({ fullScreen: true }); saveWindow(); });
  win.on("leave-full-screen", () => { send({ fullScreen: false }); saveWindow(); });
  // A crashed page is an empty window for good. One that crashes again within a minute may do so each time it loads, so it waits.
  let crashedAt = -Infinity;
  win.webContents.on("render-process-gone", () => {
    const again = performance.now() - crashedAt < 60e3;
    crashedAt = performance.now();
    setTimeout(() => { if (win && !win.isDestroyed()) win.webContents.reload(); }, again ? 10e3 : 0);
  });
  win.webContents.once("did-finish-load", () => log.write("info", "window-loaded", { msSinceStart: Math.round(performance.now() - t0) }));
  // Links open in the user's browser, never inside the app window.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) void shell.openExternal(url); return { action: "deny" }; });
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  // Set by the dev server alone: an installed copy shows only its own page.
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else void win.loadFile(join(__dirname, "../renderer/index.html"));
}

// A folder that appears while the app runs is offered as at start, and saved, so Settings never shows one unsaved.
// Computed inside the queue, so it builds on a change the person is saving at that moment.
async function offerNewFolders(): Promise<void> {
  const run = settingsQueue.then(async () => {
    if (!settings.folders) return;
    const own = withEnvFolders(settings.folders, settings.seenFolders ?? [], envFolders());
    const offered = withKnownFolders(own.folders, folderCandidates(), own.seen);
    if (offered.folders.length !== settings.folders.length) await applySettings({ folders: offered.folders, seenFolders: offered.seen });
  });
  settingsQueue = run.catch(() => {});
  await run.catch(() => { /* offered again at the next snapshot */ });
}
/** A newly found tool gets its limits read now, from every folder it has, rather than at the next scheduled check. */
const askNew = (ids: ToolId[]) => { for (const s of sources()) if (!s.startsWith("hub:") && ids.includes(sourceTool(s)) && tools[sourceTool(s)]?.found) poller.refresh(s); };
/** What came to this computer since: a tool's first history folder, and a tool that was not here. Only file names are looked at to notice either. */
async function findNew(): Promise<void> {
  await offerNewFolders();
  const late = TOOL_IDS.filter((t) => tools[t]?.found === false && seenTool(t).found);
  if (late.length) { await discoverTools(late); askNew(late); }
}
/** A page in a covered window draws nothing and never says so. */
const SHOWN_AT_LATEST_MS = 10e3;
/**
 * The first read of the history starts once the page has drawn what was saved: on a slow disk it holds this process for
 * many seconds, and the window would stay empty for as long. Until then nothing else reads the history either.
 */
let reading = false;
function startReading(): void {
  if (reading) return;
  reading = true;
  void history.start(); // live: a new response shows within seconds
}
ipcMain.on("app:shown", startReading);
ipcMain.handle("app:snapshot", async (): Promise<WireSnapshot> => {
  await offerNewFolders();
  if (!reading) setTimeout(startReading, SHOWN_AT_LATEST_MS).unref();
  return toWire(snapshot()) as WireSnapshot;
});
ipcMain.handle("app:refreshLimits", async (_e, source?: LimitSourceId) => {
  if (!settings.folders) return {};
  const t = typeof source === "string" && sources().includes(source) ? source : undefined;
  // A tool installed or updated after launch is found here, not only after a restart. A hub account needs no installed tool.
  const missing = t?.startsWith("hub:") ? [] : TOOL_IDS.filter((id) => (t ? id === sourceTool(t) : hasLimits(id)) && (!tools[id]?.found || (t && poller.snapshot()[t].lastAttempt?.state.kind === "old-version")));
  if (missing.length) await discoverTools(missing);
  return poller.refresh(t);
});
ipcMain.handle("app:rescan", async () => {
  startReading();
  const missing = TOOL_IDS.filter((id) => !tools[id]?.found);
  if (settings.folders) await discoverTools();
  else { for (const t of TOOL_IDS) tools[t] = seenTool(t); send({ tools, folderCandidates: folderCandidates() }); }
  askNew(missing);
  await history.rescan();
  return { status: history.status, records: history.count, change: history.lastRead.change, errors: history.lastRead.errors, saveError: history.lastRead.saveError } satisfies RescanResult;
});
// One settings change at a time, each applied to the latest saved settings.
let settingsQueue: Promise<unknown> = Promise.resolve();
ipcMain.handle("app:setSettings", (_e, patch: Partial<Settings>) => {
  startReading(); // the person has pressed something, so the page is there
  const run = settingsQueue.then(() => applySettings(patch));
  settingsQueue = run.catch(() => {});
  return run;
});
async function applySettings(patch: Partial<Settings>): Promise<Settings> {
  const next = { ...settings };
  if (patch.theme && ["system", "light", "dark"].includes(patch.theme)) next.theme = patch.theme;
  if (patch.limitIntervalMin && INTERVAL_PRESETS.includes(patch.limitIntervalMin as (typeof INTERVAL_PRESETS)[number])) next.limitIntervalMin = patch.limitIntervalMin;
  if (patch.folders !== undefined) {
    next.folders = cleanFolders(patch.folders);
    // Every folder the page offered was the person's to keep or remove: none is added again at a later start.
    next.seenFolders = [...new Set([...(settings.seenFolders ?? []), ...(strings(patch.seenFolders) ?? []), ...(next.folders ?? []).map(folderKey)])];
  }
  Object.assign(next, cleanLookPatch(patch));
  const intervalChanged = next.limitIntervalMin !== settings.limitIntervalMin;
  const hiddenChanged = JSON.stringify(next.hiddenLimits) !== JSON.stringify(settings.hiddenLimits);
  const foldersChanged = JSON.stringify(next.folders) !== JSON.stringify(settings.folders);
  await saveSettings(next); // a failed write rejects before anything changes; the renderer reports it
  const loginChanged = next.startAtLogin !== settings.startAtLogin;
  settings = next;
  begin();
  applyTheme();
  if (loginChanged) applyLogin();
  if (intervalChanged) poller.reschedule();
  send({ settings });
  // New or removed folders: read again now.
  if (foldersChanged) {
    if (reading) void history.restart();
    readSignIns();
  } else if (hiddenChanged) poller.setSources(sources());
  return settings;
}
ipcMain.handle("app:saveDashboards", async (_e, v: unknown) => {
  const next = cleanDashboards(v);
  if (!next.length) return; // at least one dashboard always exists
  const write = store.write("dashboards.json", next);
  dashWrite = write.catch(() => {});
  await write;
  dashboards = next;
  // Kept current in the snapshot for a page that mounts later; the open page already holds this state.
  send({ dashboards });
});
ipcMain.handle("app:fullScreen", (_e, on: unknown) => { if (win) win.setFullScreen(typeof on === "boolean" ? on : !win.isFullScreen()); });
// Icons only for project folders that appear in recorded usage, and only while the setting is on.
ipcMain.handle("app:projectIcons", async (_e, paths: unknown) => {
  if (!settings.projectIcons || !Array.isArray(paths)) return {};
  const known = new Set(history.projects());
  const list = paths.filter((p): p is string => typeof p === "string" && known.has(p) && isAbsolute(p)).slice(0, 200);
  return Object.fromEntries(await Promise.all(list.map(async (p) => [p, await projectIcon(p)] as const)));
});
ipcMain.handle("app:openLogs", () => shell.openPath(log.dir));
/** One line per tool: versions, counts and discriminator names, never a value from a record. */
function formatLines(): string[] {
  return sourceHealth(history.status, tools, poller.snapshot()).filter((s) => s.history || s.limits).map((s) => {
    const h = s.history, parts = [`${s.tool} ${s.version ?? "version unknown"}`, s.changed?.kind === "unreadable" ? "DATABASE UNREADABLE" : s.changed ? `FORMAT CHANGED (${s.changed.kind})` : "format ok"];
    if (h) parts.push(`newest ${h.lines} lines, ${h.skipped} skipped`, `unknown types ${Object.entries(h.unknown).map(([k, n]) => `${k} x${n}`).join(" ") || "none"}`);
    if (h?.dbError?.kind === "schema") parts.push(`missing ${h.dbError.missing}`);
    if (s.limits) parts.push(`limits ${s.limits.kind}${s.limits.fields.length ? ` with fields ${s.limits.fields.join(" ")}` : ""}${s.limits.version ? ` from ${s.limits.version}` : ""}`);
    return `  ${parts.join(", ")}`;
  });
}
ipcMain.handle("app:diagnostics", () => {
  const text = [
    `Toolstat ${app.getVersion()} (Electron ${process.versions.electron}, ${process.platform} ${process.arch})`,
    `History: ${history.count} responses, ${history.status.filesTotal} files, complete ${history.status.complete}, skipped lines ${history.status.skippedLines}`,
    `Tools: ${TOOL_IDS.map((t) => `${t} ${tools[t]?.found ? tools[t]?.version ?? "found" : "not found"}`).join(", ")}`,
    "Formats:", ...formatLines(),
    `Hub: ${settings.hubUrl ? `${hub.entries.length} accounts${hub.state().error ? `, ${hub.state().error}` : ""}` : "not connected"}`,
    "Logs and crash dumps: in Toolstat's data folder on this computer; Settings can open it.",
    "", "Newest log entries:", ...log.entries(60),
  ].join("\n");
  clipboard.writeText(text);
  return text;
});
// The page's own errors and slow updates, checked and size-limited before they are written.
ipcMain.on("app:log", (_e, level: unknown, event: unknown, data: unknown) => {
  if (!["info", "warn", "error"].includes(level as string) || typeof event !== "string" || event.length > 60) return;
  let d: Record<string, unknown> = {};
  try { const j = JSON.stringify(data ?? {}); d = j.length <= 4000 ? JSON.parse(j) : { truncated: j.slice(0, 4000) }; } catch { /* unserialisable: event name only */ }
  log.write(level as "info", `page:${event}`, d);
});
let discovering: AbortController | null = null;
ipcMain.handle("app:pickFolder", async (): Promise<DiscoverReply | null> => {
  // Test hook: the folder a drive of the app picks, since a native dialog cannot be clicked through DevTools.
  const picked = process.env.TOOLSTAT_PICK_FOLDER;
  const r = picked ? { canceled: false, filePaths: [picked] } : win ? await dialog.showOpenDialog(win, { title: "Choose a folder or drive to search for history", defaultPath: home(), properties: ["openDirectory"] }) : null;
  if (!r || r.canceled || !r.filePaths[0] || !mayLookIn(r.filePaths[0])) return null;
  discovering?.abort();
  const ac = (discovering = new AbortController());
  const t0 = Date.now();
  const reply = await discover(r.filePaths[0], { signal: ac.signal, onProgress: (p) => { if (win && !win.isDestroyed()) win.webContents.send("app:discoverProgress", p); } });
  log.write("info", "discover", { ms: Date.now() - t0, folders: reply.folders, found: reply.found.length, complete: reply.complete });
  if (discovering === ac) discovering = null;
  return reply;
});
ipcMain.on("app:discoverCancel", () => discovering?.abort());

ipcMain.handle("app:hub:save", (_e, url: unknown, key: unknown, requestId: unknown) => (settings.folders ? hub.connect(url, key, requestId) : { ok: false, reason: "Press Start first." }));
ipcMain.handle("app:hub:cancel", (_e, requestId: unknown) => hub.cancel(requestId));
ipcMain.handle("app:hub:remove", () => hub.remove());

ipcMain.handle("app:update:check", async () => { if (settings.folders) await updater.check(); return updater.state; });
ipcMain.handle("app:update:install", () => updater.install());

/** The sign-in a terminal was opened for: its limits are read again as soon as its files change, else every 15 seconds, for ten minutes or until it is signed in. */
let signingIn: ReturnType<typeof setInterval> | undefined;
function watchSignIn(source: LimitSourceId, dir: string): void {
  const files = () => signInFiles(sourceTool(source), dir).join(), t0 = Date.now();
  let seen = files(), asked = t0;
  clearInterval(signingIn);
  signingIn = setInterval(() => {
    const st = poller.snapshot()[source], last = st?.lastAttempt;
    if (!st || Date.now() - t0 > 10 * 60e3 || (last && last.observedAt > t0 && last.state.kind !== "signed-out")) return clearInterval(signingIn);
    const now = files();
    if ((now !== seen || Date.now() - asked >= 15e3) && poller.recheck(source).started) { seen = now; asked = Date.now(); }
  }, 2000);
}
ipcMain.handle("app:signIn", async (_e, source: LimitSourceId) => {
  const a = signIns.find((x) => x.source === source), path = a && tools[a.tool]?.path;
  if (!settings.folders || !path || !TOOLS[a.tool].login) return { ok: false };
  const ok = await openSignIn(a.tool, path, join(dataDir, "claude-cwd"), homeFor(source));
  if (ok) watchSignIn(source, a.dir);
  return { ok };
});

let reopening = false;
app.on("second-instance", () => {
  // Closing can take seconds, and the start that ended here would leave nothing open. An update opens the app itself.
  if (quitting) {
    if (!reopening && updater.state.phase !== "installing") { reopening = true; openAgain(); }
    return;
  }
  if (!win) createWindow(); else { if (win.isMinimized()) win.restore(); if (!win.isVisible()) win.show(); win.focus(); }
});

function applyLogin() {
  if (madeUpHome()) return; // a test never changes this computer's startup list
  if (process.platform === "linux") {
    try { setLinuxAutostart(settings.startAtLogin); } catch (e) { log.write("warn", "autostart", { error: (e as Error).message }); }
    return;
  }
  app.setLoginItemSettings({ openAtLogin: settings.startAtLogin });
}

/** A look at the known places costs a few folder names, so a tool used for the first time shows well within a minute. */
const FIND_NEW_MS = 30e3;
let begun = false;
/** Starts what runs a tool or calls out, once, and only after Start: until then Toolstat looks at file names alone. */
function begin(): void {
  if (begun || !settings.folders) return;
  begun = true;
  void discoverTools().then(() => poller.run()).then(() => updater.start());
  setInterval(() => void updater.check(), 24 * 3600e3).unref();
  setInterval(() => void findNew(), FIND_NEW_MS).unref();
  hub.start(() => settings.limitIntervalMin);
  const refreshPrices = () => prices.refreshIfDue().then((changed) => { if (changed) send({ prices: prices.table }); });
  void refreshPrices();
  setInterval(() => void refreshPrices(), 3600e3).unref();
}

app.whenReady().then(() => {
  app.setName("Toolstat");
  const renamed = name !== "Toolstat";
  if (renamed && process.platform === "win32") app.setLoginItemSettings({ openAtLogin: false, name: FORMER_LOGIN_ITEM });
  if (renamed && process.platform === "linux") removeFormerAutostart();
  // An AppImage moves or is replaced by a new version's file: the autostart entry follows the one running now.
  if ((renamed || process.platform === "linux") && settings.startAtLogin) applyLogin();
  // No menu bar on Windows and Linux: Alt+digit switches pages, and Ctrl+R or Ctrl+W must not reload or close.
  // The Mac keeps a menu bar, without Electron's Reload and Developer Tools.
  Menu.setApplicationMenu(process.platform === "darwin" ? Menu.buildFromTemplate([{ role: "appMenu" }, { role: "fileMenu" }, { role: "editMenu" }, { label: "View", submenu: [{ role: "togglefullscreen" }] }, { role: "windowMenu" }]) : null);
  applyTheme();
  // With a language set, Electron fetches its spelling dictionary from Google at every first start, even with `spellcheck` off
  // in the window. Turning the checker off here comes too late to stop that; leaving it no language does not.
  session.defaultSession.setSpellCheckerLanguages([]);
  createWindow();
  begin();
  setInterval(() => { if (reading) void history.poll(); }, 60e3).unref();
  setInterval(lookNow, 60e3);
  powerMonitor.on("lock-screen", () => poller.look({ locked: true }));
  powerMonitor.on("unlock-screen", () => { poller.look({ locked: false }); lookNow(); });
  powerMonitor.on("resume", () => { poller.reschedule(); if (reading) void history.rescan(); });
});

// Quit only after running limit checks are cancelled and their tool processes have ended.
let quitting = false;
app.on("before-quit", (e) => {
  if (quitting) return;
  e.preventDefault();
  quitting = true;
  log.write("info", "quit");
  history.close();
  void quitWhenSettled([poller.stop(), dashWrite, store.flush(2000)], () => app.quit());
});
// Asked to end with its window open, the page sends its last change only as the window closes, after the wait above.
let landed = false;
app.on("will-quit", (e) => {
  if (landed) return;
  e.preventDefault();
  landed = true;
  void quitWhenSettled([store.flush(5000)], () => app.quit()); // a busy disk took over 3 s for one write; no window is left to hold up
});
// A Mac app stays in the Dock when its window closes; clicking the Dock icon opens it again.
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
app.on("activate", () => { if (!win && app.isReady() && !quitting) createWindow(); });
