// Electron stood in for, so a test can start the main process itself: vi.mock("electron", async () => (await import("./electron")).electron).
import type { WirePatch } from "../src/shared/types";

type Handler = (e: unknown, ...a: unknown[]) => unknown;
const handlers = new Map<string, Handler>(), appEvents = new Map<string, (e: { preventDefault(): void }) => void>();
/** Electron's folders by name; a test sets `appData` before it imports the main process. */
export const paths = new Map<string, string>();
/** Each change the app asked of the computer's startup list. */
export const loginItems: unknown[] = [];
/** Each update the page was sent. */
export const sent: WirePatch[] = [];
let quit: () => void = () => {};

/** What the page would ask over `channel`. */
export const ask = <T>(channel: string, ...a: unknown[]) => handlers.get(channel)!({}, ...a) as Promise<T>;
export const quitApp = () => new Promise<void>((done) => { quit = done; appEvents.get("before-quit")!({ preventDefault() {} }); });

/** The last step of ending, with every window closed: resolves once the app may end, with whether it held that back. */
export const willQuit = () => new Promise<boolean>((done) => { let held = false; quit = () => done(held); appEvents.get("will-quit")?.({ preventDefault() { held = true; } }); if (!held) done(false); });
/** What the system tells the app, such as a second start. */
export const appEvent = (e: string) => appEvents.get(e)!({ preventDefault: on });
/** Each time the app asked to be opened again after it ends. */
export const relaunches: unknown[] = [];

/** The spelling languages the app set, with the windows open by then. */
export const spelling: { languages: string[]; windows: number }[] = [];

/** Every request made through Chromium's network, which knows the system's proxy. */
export const requests: { url: string; init: RequestInit }[] = [];

const on = () => {};
type Listener = (...a: unknown[]) => void;
/** Something the app listens to, and a test makes happen. */
class Source { private readonly heard: [string, Listener][] = []; on = (e: string, f: Listener) => { this.heard.push([e, f]); }; once = this.on; happen = (e: string, ...a: unknown[]) => { for (const [n, f] of this.heard) if (n === e) f({ preventDefault: on }, ...a); }; }
class WebContents extends Source { send = (c: string, p: WirePatch) => { if (c === "app:update") sent.push(p); }; setWindowOpenHandler = on; reloads = 0; reload = () => { this.reloads++; }; }
class BrowserWindow extends Source { constructor() { super(); windows.push(this); } webContents = new WebContents(); loadFile = async () => {}; loadURL = async () => {}; isDestroyed = () => false; isFullScreen = () => false; isFocused = () => false; isMinimized = () => false; }
/** Every window the app opened. */
export const windows: BrowserWindow[] = [];
export const electron = {
  BrowserWindow, app: { setName: on, setPath: (n: string, p: string) => paths.set(n, p), getPath: (n: string) => paths.get(n), requestSingleInstanceLock: () => true, getVersion: () => "0", isPackaged: false, isReady: () => true, whenReady: () => Promise.resolve(), setLoginItemSettings: (s: unknown) => loginItems.push(s), quit: () => quit(), relaunch: (o: unknown) => relaunches.push(o), on: (e: string, f: never) => appEvents.set(e, f) },
  ipcMain: { handle: (c: string, f: Handler) => handlers.set(c, f), on: (c: string, f: Handler) => handlers.set(c, f) }, crashReporter: { start: on }, Menu: { setApplicationMenu: on, buildFromTemplate: on }, nativeTheme: { shouldUseDarkColors: true, on }, powerMonitor: { on },
  safeStorage: { isEncryptionAvailable: () => false, isAsyncEncryptionAvailable: async () => false, getSelectedStorageBackend: () => "basic_text" }, screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1000, height: 1000 } }) }, net: { fetch: (url: string, init: RequestInit = {}) => { requests.push({ url, init }); return fetch(url, init); } }, session: { defaultSession: { setSpellCheckerLanguages: (languages: string[]) => spelling.push({ languages, windows: windows.length }) } }, dialog: {}, clipboard: {}, shell: {},
};
