// One limit check of any source: the hub's account, or the installed tool through its own reader.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { compareVersions, TOOLS } from "@shared/tool-table";
import { sourceTool, type LimitSourceId, type LimitState, type LimitToolId, type ToolId, type ToolInfo } from "@shared/types";
import type { Log } from "../log";
import { readAntigravityLimits } from "./antigravity";
import { CLAUDE_FRESHNESS, readClaudeLimits } from "./claude";
import { readCodexLimits } from "./codex";
import { readGrokLimits } from "./grok";
import type { HubConnection } from "./hub-connection";
import { readKimiLimits } from "./kimi";
import { readMuseLimits } from "./muse";
import type { Reader } from "./poller";

export interface ReaderOptions {
  hub: Pick<HubConnection, "listed" | "read">;
  /** Settles once the installed tools have been looked for. */
  ready: () => Promise<unknown> | null;
  /** Whether the source is still wanted: the hub's first list can take a line's place while its check waits. */
  wanted: (source: LimitSourceId) => boolean;
  tool: (tool: ToolId) => ToolInfo | null;
  /** The folder a source reads, when it is not its tool's default. */
  home: (source: LimitSourceId) => string | undefined;
  dataDir: string;
  appVersion: string;
  hashKey: () => Buffer;
  log: Log;
}

type Reply = Omit<Awaited<ReturnType<Reader>>, "version"> & { version?: string | null };
interface Ask { path: string; cwd: string; home?: string; appVersion: string; hashKey: Buffer; signal: AbortSignal }

/** Each limit tool's reader; a reply without a version takes the installed one's. */
const READERS: Record<LimitToolId, (a: Ask) => Promise<Reply>> = {
  claude: async ({ path, cwd, home, hashKey, signal }) => ({ ...(await readClaudeLimits(path, cwd, 45_000, signal, { home, hashKey })), freshness: CLAUDE_FRESHNESS, ...(home ? {} : { defaultSignIn: true as const }) }),
  codex: ({ path, cwd, home, appVersion, hashKey, signal }) => readCodexLimits(path, cwd, appVersion, 30_000, signal, hashKey, home),
  muse: ({ path, cwd, signal }) => readMuseLimits(path, cwd, 30_000, signal),
  grok: ({ path, cwd, home, appVersion, signal }) => readGrokLimits(path, cwd, appVersion, 30_000, signal, home),
  kimi: ({ path, cwd, home, signal }) => readKimiLimits(path, cwd, 30_000, signal, home),
  antigravity: async ({ path, cwd, signal }) => ({ state: await readAntigravityLimits(path, cwd, 30_000, signal) }),
};

/** A reply that can't be read, or a command the tool doesn't know, from a version older than any its limits were read from, is that version's doing. A failed check, such as an offline one, is not. */
export function ageState(tool: LimitToolId, state: LimitState, version: string | null): LimitState {
  const { since } = TOOLS[tool].limits!;
  if (state.kind !== "unrecognised" || !version || compareVersions(version, since) >= 0) return state;
  return { kind: "old-version", detail: `Version ${version} can't report its limits; ${since} and newer can.` };
}

/** Waits for `p`, but no longer than the check it belongs to: a cancelled one must end at once, or it holds up closing. */
const orCancelled = <T>(p: Promise<T>, signal: AbortSignal): Promise<T> => new Promise((resolve, reject) => {
  const stop = () => reject(new Error("The check was cancelled."));
  if (signal.aborted) return stop();
  signal.addEventListener("abort", stop, { once: true });
  p.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
});

export function limitReader(o: ReaderOptions): Reader {
  // An empty folder of Toolstat's own, so no tool takes a project's settings into a check.
  const cwd = join(o.dataDir, "claude-cwd");
  const installed: Reader = async (source, signal) => {
    const tool = sourceTool(source), info = o.tool(tool);
    if (!info?.path || !o.wanted(source)) return { state: { kind: "not-found" }, version: null };
    mkdirSync(cwd, { recursive: true });
    const r = await READERS[tool]({ path: info.path, cwd, home: o.home(source), appVersion: o.appVersion, hashKey: o.hashKey(), signal }), version = r.version ?? info.version;
    return { ...r, state: ageState(tool, r.state, version), version };
  };
  return async (source, signal) => {
    const hub = source.startsWith("hub:");
    if (!hub) await orCancelled(Promise.resolve(o.ready()), signal);
    // The hub's first list decides whether a tool whose limits name no account (agy) is asked at all.
    if (hub || TOOLS[sourceTool(source)].hubFirst) await orCancelled(o.hub.listed, signal);
    const t0 = Date.now();
    const r = hub ? { ...(await o.hub.read(source, signal)), version: null } : await installed(source, signal);
    if (r.state.kind !== "not-found") o.log.write(r.state.kind === "rows" ? "info" : "warn", "limit-check", { tool: sourceTool(source), ...(hub ? { via: "hub" } : {}), state: r.state.kind, ms: Date.now() - t0, version: r.version, ...(r.fields ? { fields: r.fields } : {}) });
    return r;
  };
}
