// Line parsers for each tool's local history. Pure functions: no file access, so fixtures can drive them.
import type { UsageRecord } from "@shared/types";

export interface KeyedRecord extends UsageRecord {
  /** Identity of the model response, used to drop repeated copies. */
  key: string;
  /** Codex: the turn the record belongs to, resolved against the whole file when merging. */
  turnId?: string;
  /** Pi: a forked session's copy of a response its parent session made. */
  copied?: true;
}

const num = (v: unknown): number | null => (typeof v === "number" && v >= 0 && v <= Number.MAX_SAFE_INTEGER ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const time = (v: unknown): number | null => {
  if (typeof v !== "string") return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
};

export interface ParseCounters {
  /** Lines that were not valid JSON (often a line still being written). */
  malformed: number;
  /** Usage lines missing a required field. */
  incomplete: number;
  /** Lines with a token field under a discriminator the reader doesn't know, by that discriminator. */
  unknownType?: Record<string, number>;
  /** The tool version the lines name, where the format records one. */
  version?: string;
}

/** A tool version as it may be shown and copied: a version string, never other text a record carries there. */
const version = (v: unknown): string | undefined => (typeof v === "string" && /^\d+(\.\d+)*[\w.+-]{0,30}$/.test(v) ? v : undefined);

export const newCounters = (): ParseCounters => ({ malformed: 0, incomplete: 0 });

/** A line's JSON; null, and counted, when it isn't any. */
function json(line: string, c: ParseCounters): any {
  try { return JSON.parse(line); } catch { c.malformed++; return null; }
}
/** A usage line without a required figure. */
const incomplete = (c: ParseCounters): null => { c.incomplete++; return null; };

export type LineTool = "claude" | "codex" | "muse" | "grok" | "kimi" | "pi";

/**
 * The discriminators each reader knows on lines that carry a token field: the usage it reads and the events it skips
 * on purpose, as seen in every history file checked on Windows and a Mac. The token field must be a key of
 * the parsed line, so text that quotes a record never counts. Any other discriminator there is a format change.
 */
const FORMATS: Record<LineTool, { token: string; known: ReadonlySet<string>; of: (d: any) => unknown }> = {
  claude: { token: "input_tokens", known: new Set(["assistant", "user", "system", "summary", "progress", "attachment"]), of: (d) => d?.type },
  codex: { token: "input_tokens", known: new Set(["token_usage_record", "event_msg/token_count", "session_meta", "turn_context", "response_item", "compacted"]), of: (d) => (d?.type === "event_msg" ? `event_msg/${d.payload?.type}` : d?.type) },
  muse: {
    token: "input_tokens",
    known: new Set(["runtime.session/model_completed", "runtime.session/goal_usage_attribution", "runtime.session/context_compaction_installed", "runtime.session/context_projection_checkpoint", "runtime.session/automated_review_completed", "runtime.session/workflow_child_lifecycle", "runtime.session.metadata", "subagent.control.runtime_observed"]),
    of: (d) => (d?.payload?.event?.kind ? `${d.payload_type}/${d.payload.event.kind}` : d?.payload_type),
  },
  grok: { token: "inputTokens", known: new Set(["turn_completed"]), of: (d) => d?.params?.update?.sessionUpdate ?? d?.method },
  kimi: { token: "inputOther", known: new Set(["usage.record/turn", "usage.record/session", "context.append_loop_event", "agent.message.appended"]), of: (d) => (d?.usageScope ? `${d.type}/${d.usageScope}` : d?.type) },
  pi: { token: "totalTokens", known: new Set(["message/assistant", "message/toolResult", "usage", "compaction", "branch_summary"]), of: (d) => (d?.type === "message" ? `message/${d.message?.role}` : d?.type) },
};

function hasKey(v: unknown, key: string): boolean {
  if (Array.isArray(v)) return v.some((x) => hasKey(x, key));
  if (!v || typeof v !== "object") return false;
  return key in v || Object.values(v).some((x) => hasKey(x, key));
}

/** Count a line that gave no record but carries a token field under a discriminator its reader doesn't know. */
export function noteUnknown(tool: LineTool, line: string, c: ParseCounters): void {
  const f = FORMATS[tool];
  if (!line.includes(f.token) && !line.includes("\\u")) return;
  let d: unknown;
  try { d = JSON.parse(line); } catch { return; }
  if (!hasKey(d, f.token)) return;
  const raw = f.of(d);
  const name = typeof raw === "string" && /^[\w./:-]{1,80}$/.test(raw) ? raw : "(none)";
  if (f.known.has(name)) return;
  const seen = (c.unknownType ??= Object.create(null) as Record<string, number>);
  if (Object.hasOwn(seen, name) || Object.keys(seen).length < 20) seen[name] = (seen[name] ?? 0) + 1;
}

/** Input that includes its cached part, split into categories that never overlap. Without the cached figure the uncached share is unknown, never priced as all of it. */
function splitIncluded(input: number | null, output: number | null, readRaw: number | null, writeRaw: number | null): Pick<UsageRecord, "input" | "cacheRead" | "cacheWrite" | "cacheWrite1h" | "output" | "inputUnsplit"> | null {
  if (input == null || output == null) return null;
  const cacheRead = readRaw == null ? null : Math.min(input, readRaw);
  const cacheWrite = writeRaw == null ? null : Math.min(input - (cacheRead ?? 0), writeRaw);
  return { input: input - (cacheRead ?? 0) - (cacheWrite ?? 0), cacheRead, cacheWrite, cacheWrite1h: 0, output, ...(cacheRead == null ? { inputUnsplit: true } : {}) };
}

// ------------------------------------------------------------------ Claude Code

/**
 * One assistant line from ~/.claude/projects. Returns null for anything that is not billable model usage.
 * input_tokens, cache_creation_input_tokens, cache_read_input_tokens and output_tokens are separate
 * categories; output already contains thinking tokens.
 */
export function parseClaudeLine(line: string, c: ParseCounters): KeyedRecord | null {
  // Cheap filter before JSON.parse: most lines (requests, attachments, user turns) are not usage.
  if (!/"type"\s*:\s*"assistant"/.test(line)) return null;
  const d = json(line, c);
  if (d?.type !== "assistant") return null;
  c.version = version(d.version) ?? c.version;
  const m = d.message;
  const u = m?.usage;
  // Every assistant line carries usage, so one without it is a renamed field.
  if (!u || typeof u !== "object") return incomplete(c);
  if (m.model === "<synthetic>") return null; // local command output, no model call
  const ts = time(d.timestamp);
  const input = num(u.input_tokens);
  const output = num(u.output_tokens);
  if (ts == null || input == null || output == null) return incomplete(c);
  // A category the record does not carry stays not reported (null), never zero.
  const cacheRead = num(u.cache_read_input_tokens);
  const cacheWrite = num(u.cache_creation_input_tokens);
  const oneHour = Math.min(cacheWrite ?? 0, num(u.cache_creation?.ephemeral_1h_input_tokens) ?? 0);
  const id = str(m.id);
  const req = str(d.requestId);
  return {
    key: `claude:${id ?? "?"}:${req ?? d.uuid ?? ts}`,
    ts,
    tool: "claude",
    model: str(m.model) ?? "unknown",
    project: str(d.cwd),
    input,
    cacheRead,
    cacheWrite,
    cacheWrite1h: oneHour,
    output,
  };
}

/** Windows names one folder however its letters are cased and with or without the \?\ prefix. */
export const LONG_PREFIX = /^\\\\\?\\/;
export const samePath = (p: string) => { const q = p.replace(LONG_PREFIX, ""); return /^[A-Za-z]:/.test(q) ? q.toLowerCase() : p; };

/**
 * Which of two copies of one Claude or Pi response to keep. A Pi response outranks a forked session's copy of it.
 * Claude writes one line per content block of a response, all with the same message id and request id.
 * Earlier copies can carry a partial output count, so keep the copy with the largest output. Copies that tie can
 * name different folders (a resumed session); the shorter folder wins (a folder before any inside it), then the smaller name, so the order files are read in never decides.
 */
export function preferCopy(a: KeyedRecord, b: KeyedRecord): KeyedRecord {
  if (!a.copied !== !b.copied) return a.copied ? b : a;
  if (b.output !== a.output) return b.output > a.output ? b : a;
  if (a.project == null || b.project == null) return b.project != null ? b : a;
  // One order over all copies: the shorter folder first, which puts a folder before any inside it, then by name.
  const pa = samePath(a.project), pb = samePath(b.project);
  if (pa.length !== pb.length) return pb.length < pa.length ? b : a;
  if (pa !== pb) return pb < pa ? b : a;
  return b.project < a.project ? b : a;
}

// ------------------------------------------------------------------ Codex

export interface CodexState {
  turns: Record<string, { model: string | null; cwd: string | null }>;
  lastModel: string | null;
  lastCwd: string | null;
  sessionCwd: string | null;
  sessionId: string | null;
  /** The conversation a fork or subagent belongs to (`session_id` of the first header), shared by every copy of its turns. */
  rootId: string | null;
  /** Seen a usable token_usage_record; when present, token_count events are not used. */
  hasUsageRecords: boolean;
  /** Last cumulative total from token_count, to skip repeats in the fallback path. */
  lastCumulative: number | null;
  fallbackSeq: number;
}

export const newCodexState = (): CodexState => ({
  turns: {},
  lastModel: null,
  lastCwd: null,
  sessionCwd: null,
  sessionId: null,
  rootId: null,
  hasUsageRecords: false,
  lastCumulative: null,
  fallbackSeq: 0,
});

/**
 * Codex usage: input_tokens includes cached_input_tokens (and cache writes, which the total leaves no
 * room for); output_tokens includes reasoning_output_tokens.
 */
const codexUsage = (u: any) => splitIncluded(num(u?.input_tokens), num(u?.output_tokens), num(u?.cached_input_tokens), num(u?.cache_write_input_tokens));

/** One rollout line. Updates the per-file state; returns a record for usage lines. */
export function parseCodexLine(line: string, s: CodexState, c: ParseCounters): KeyedRecord | null {
  const isUsage = line.includes('"token_usage_record"');
  const isCount = line.includes('"token_count"');
  const isCtx = line.includes('"turn_context"') || line.includes('"session_meta"');
  if (!isUsage && !isCount && !isCtx) return null;
  const d = json(line, c);
  const p = d?.payload;
  if (!p || typeof p !== "object") return null;
  if (d.type === "session_meta") {
    s.sessionCwd = str(p.cwd) ?? s.sessionCwd;
    s.sessionId = str(p.id) ?? s.sessionId;
    s.rootId ??= str(p.session_id) ?? str(p.id);
    c.version = version(p.cli_version) ?? c.version;
    return null;
  }
  if (d.type === "turn_context") {
    const model = str(p.model);
    const cwd = str(p.cwd);
    if (str(p.turn_id)) s.turns[p.turn_id] = { model, cwd };
    s.lastModel = model ?? s.lastModel;
    s.lastCwd = cwd ?? s.lastCwd;
    return null;
  }
  const ts = time(d.timestamp);
  if (d.type === "token_usage_record") {
    const usage = codexUsage(p.usage);
    if (ts == null || !usage) return incomplete(c);
    s.hasUsageRecords = true;
    const turn = str(p.turn_id) ? s.turns[p.turn_id] : undefined;
    return {
      turnId: str(p.turn_id) ?? undefined,
      key: `codex:${str(p.response_id) ?? `${str(p.session_id) ?? s.sessionId}:${d.ordinal ?? ts}`}`,
      ts,
      tool: "codex",
      model: turn?.model ?? s.lastModel ?? "unknown",
      project: turn?.cwd ?? s.lastCwd ?? s.sessionCwd,
      ...usage,
    };
  }
  if (d.type === "event_msg" && p.type === "token_count") {
    // Fallback for older rollouts that have no token_usage_record lines.
    if (s.hasUsageRecords || !p.info) return null;
    const cum = num(p.info.total_token_usage?.total_tokens);
    if (cum != null && cum === s.lastCumulative) return null; // repeated report, no new usage
    const usage = codexUsage(p.info.last_token_usage);
    if (ts == null || !usage) return incomplete(c);
    s.lastCumulative = cum;
    s.fallbackSeq++;
    return {
      // A fork copies its parent's turns with new stamps but the same counts: the conversation, running total and the turn's own counts name a turn in every copy.
      key: `codex-tc:${s.rootId ?? "?"}:${cum ?? s.fallbackSeq}:${usage.input}:${usage.cacheRead ?? 0}:${usage.output}`,
      ts,
      tool: "codex",
      model: s.lastModel ?? "unknown",
      project: s.lastCwd ?? s.sessionCwd,
      ...usage,
    };
  }
  return null;
}

// ------------------------------------------------------------------ Muse Code

export interface MuseState {
  /** From the session's metadata record; subagent files have none and take their parent session's. */
  workspace: string | null;
  model: string | null;
}
export const newMuseState = (): MuseState => ({ workspace: null, model: null });

/**
 * One line of a Muse `session.jsonl`. Usage is in `runtime.session` run events of kind `model_completed`.
 * input_tokens includes the cached part (cache_read_tokens, also given as cached_tokens): the
 * cached count stays below input_tokens and grows with the conversation. Cache writes
 * are treated the same way, so the total stays input_tokens + output_tokens, as Muse reports. output_tokens
 * already contains reasoning_tokens. The format is Muse's own, not a published contract.
 */
export function parseMuseLine(line: string, st: MuseState, c: ParseCounters): KeyedRecord | null {
  const isMeta = line.includes('"runtime.session.metadata"');
  if (!isMeta && !line.includes('"model_completed"')) return null;
  const d = json(line, c);
  const p = d?.payload;
  if (d?.payload_type === "runtime.session.metadata") {
    st.workspace = str(p?.record?.workspace_root) ?? st.workspace;
    st.model = str(p?.record?.model_id) ?? st.model;
    return null;
  }
  const e = p?.event;
  if (d?.payload_type !== "runtime.session" || e?.kind !== "model_completed") return null;
  const u = e.usage;
  // A write count Muse leaves out is not reported, never zero; any writes then stay inside input, as Codex's do.
  const usage = splitIncluded(num(u?.input_tokens), num(u?.output_tokens), num(u?.cache_read_tokens) ?? num(u?.cached_tokens), num(u?.cache_write_tokens));
  const micros = num(d.recorded_at);
  if (!usage || micros == null || !str(d.id)) return incomplete(c);
  return { key: `muse:${d.id}`, ts: Math.floor(micros / 1000), tool: "muse", model: str(e.model) ?? st.model ?? "unknown", project: st.workspace, ...usage };
}

// ------------------------------------------------------------------ Grok

/**
 * One line of a Grok `updates.jsonl`. Usage is in `turn_completed` updates, one per turn, split by model in
 * `modelUsage`. inputTokens includes cachedReadTokens and cacheCreationTokens: the total is inputTokens +
 * outputTokens. outputTokens already contains reasoningTokens. The project is the session folder's parent,
 * whose name is the working folder, URL-encoded. The format is Grok's own, not a published contract.
 */
export function parseGrokLine(line: string, project: string | null, c: ParseCounters): KeyedRecord[] {
  if (!line.includes('"turn_completed"')) return [];
  const d = json(line, c);
  const up = d?.params?.update;
  if (up?.sessionUpdate !== "turn_completed") return [];
  const id = str(d.params?._meta?.eventId) ?? str(d?._meta?.eventId);
  const ts = num(d.params?._meta?.agentTimestampMs) ?? num(d?._meta?.agentTimestampMs) ?? (num(d.timestamp) == null ? null : num(d.timestamp * 1000));
  const byModel: Record<string, any> = up.usage?.modelUsage && typeof up.usage.modelUsage === "object" ? up.usage.modelUsage : {};
  if (!id || ts == null || !Object.keys(byModel).length) return incomplete(c) ?? [];
  const out: KeyedRecord[] = [];
  for (const [model, u] of Object.entries(byModel)) {
    const usage = splitIncluded(num(u?.inputTokens), num(u?.outputTokens), num(u?.cachedReadTokens), num(u?.cacheCreationTokens));
    if (!usage) { incomplete(c); continue; }
    out.push({ key: `grok:${id}:${model}`, ts, tool: "grok", model, project, ...usage });
  }
  return out;
}

/** The working folder a Grok session folder is filed under: `<encoded cwd>/<session>/updates.jsonl`. */
export function grokProject(sessionsChild: string): string | null {
  try { return str(decodeURIComponent(sessionsChild)); } catch { return null; }
}

// ------------------------------------------------------------------ Kimi Code

/**
 * One line of a Kimi Code `wire.jsonl` (one file per agent of a session). Usage is in `usage.record` lines of
 * scope `turn`, one per model call; a `session` line repeats a session's sum and is skipped. inputOther,
 * inputCacheRead and inputCacheCreation are separate categories. The format is Kimi's own.
 */
export function parseKimiLine(line: string, session: string, project: string | null, c: ParseCounters): KeyedRecord | null {
  if (!line.includes('"usage.record"') || !/"usageScope"\s*:\s*"turn"/.test(line)) return null;
  const d = json(line, c);
  if (d?.type !== "usage.record" || d.usageScope !== "turn") return null;
  const u = d.usage;
  const input = num(u?.inputOther);
  const output = num(u?.output);
  const ts = num(d.time);
  if (input == null || output == null || ts == null) return incomplete(c);
  return {
    key: `kimi:${session}:${str(d.agentId) ?? "main"}:${ts}`,
    ts,
    tool: "kimi",
    // Through a CLIProxyAPI provider that is named "hub" in its settings, Kimi Code records "hub/kimi-k3.1-pro" for its own "kimi-code/k3.1-pro".
    model: str(d.model)?.replace(/^hub\/kimi-(k\d)/, "kimi-code/$1") ?? "unknown",
    project,
    input,
    cacheRead: num(u.inputCacheRead),
    cacheWrite: num(u.inputCacheCreation),
    cacheWrite1h: 0,
    output,
  };
}

// ------------------------------------------------------------------ Pi

export interface PiState {
  project?: string | null;
  /** A forked session's start: its entries from before are copies of its parent session's. */
  forkedAt?: number;
}

/** Where Pi's own accounting (pi-coding-agent 1.10.0, `getUsageCostBreakdown()`) finds usage on an entry, and its model. */
function piUsage(d: any): { usage: any; model: string | null } | null {
  const m = d?.message;
  if (d?.type === "message" && m?.role === "assistant") return { usage: m.usage, model: str(m.responseModel) ?? str(m.model) };
  if (d?.type === "usage") return { usage: d.usage, model: str(d.model) };
  if (d?.type === "message" && m?.role === "toolResult" && m.usage) return { usage: m.usage, model: null };
  if ((d?.type === "compaction" || d?.type === "branch_summary") && d.usage) return { usage: d.usage, model: null };
  return null;
}

/**
 * One line of a Pi session file (`~/.pi/agent/sessions/<encoded cwd>/<time>_<id>.jsonl`). The first line is the
 * session header with the working folder. Usage is where Pi's own accounting counts it: on assistant replies, tool
 * results, usage entries (a cache warm-up), compactions and branch summaries; only replies and usage entries name a
 * model. Pi's Usage type (pi-ai 1.10.0) keeps input net of cache reads and writes, counts reasoning inside output and
 * cacheWrite1h inside cacheWrite, so its four figures are already separate categories. A forked session copies its
 * parent's entries with the same id and time, which key each response once. A failed call records only zeros and is
 * no usage. The format is Pi's own, not a published contract.
 */
export function parsePiLine(line: string, s: PiState, c: ParseCounters): KeyedRecord | null {
  if (!line.includes('"usage"') && !/"type"\s*:\s*"session"|"role"\s*:\s*"assistant"/.test(line)) return null;
  const d = json(line, c);
  if (d?.type === "session") {
    s.project = str(d.cwd) ?? s.project ?? null;
    if (str(d.parentSession)) s.forkedAt = time(d.timestamp) ?? undefined;
    return null;
  }
  const found = piUsage(d);
  if (!found) return null;
  const u = found.usage;
  const input = num(u?.input);
  const output = num(u?.output);
  const ts = time(d.timestamp) ?? num(d.message?.timestamp);
  if (input == null || output == null || ts == null) return incomplete(c);
  const cacheRead = num(u.cacheRead);
  const cacheWrite = num(u.cacheWrite);
  if (input + output + (cacheRead ?? 0) + (cacheWrite ?? 0) === 0) return null;
  return {
    key: `pi:${str(d.message?.responseId) ?? `${str(d.id) ?? "?"}:${ts}`}`,
    ts,
    tool: "pi",
    model: found.model ?? "unknown",
    project: s.project ?? null,
    input,
    cacheRead,
    cacheWrite,
    cacheWrite1h: Math.min(cacheWrite ?? 0, num(u.cacheWrite1h) ?? 0),
    output,
    ...(s.forkedAt != null && ts < s.forkedAt ? { copied: true as const } : {}),
  };
}

/** What a file carries from line to line, and for Kimi its session. */
export type LineState = PiState & { codex?: CodexState; muse?: MuseState };

/** The records of one line of a tool's session file. */
export function parseLine(tool: LineTool, line: string, s: LineState, session: string, c: ParseCounters): KeyedRecord[] | KeyedRecord | null {
  const got = tool === "claude" ? parseClaudeLine(line, c)
    : tool === "codex" ? parseCodexLine(line, s.codex!, c)
    : tool === "muse" ? parseMuseLine(line, s.muse!, c)
    : tool === "grok" ? parseGrokLine(line, s.project ?? null, c)
    : tool === "kimi" ? parseKimiLine(line, session, s.project ?? null, c)
    : parsePiLine(line, s, c);
  if (!got || (Array.isArray(got) && !got.length)) noteUnknown(tool, line, c);
  return got;
}
