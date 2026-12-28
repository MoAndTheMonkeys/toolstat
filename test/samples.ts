// One invented session for each tool, in the layout its reader expects. Every word, id, time and figure is made up here:
// nobody's session, not even a cleaned one, is ever copied into this repo.
import type { ToolId } from "../src/shared/types";

export interface Sample { tool: ToolId; version: string; text: string }

const lines = (...rows: unknown[]) => rows.flat().map((r) => JSON.stringify(r)).join("\n") + "\n";
/** `count` turns, one a minute from 1 January 2026, 09:00 UTC. */
const turns = <T>(count: number, of: (i: number, ms: number) => T[]) => Array.from({ length: count }, (_, i) => of(i, Date.UTC(2026, 0, 1, 9, i))).flat();
const iso = (ms: number) => new Date(ms).toISOString();
const ASK = "Draw a paper boat", ANSWER = "Here is a paper boat";

const claude = lines({ type: "custom-title", customTitle: "Paper boats", sessionId: "s1" }, turns(10, (i, ms) => {
  const line = (type: string, extra: object) => ({ type, uuid: `${type}-${i}`, sessionId: "s1", cwd: "C:\\boats", version: "2.1.322", timestamp: iso(ms), ...extra });
  // A response is written once for each block of its content: the copies share an id, and the last holds the whole output.
  const reply = (content: object, output: number) => line("assistant", { requestId: `req-${i}`, message: { id: `msg-${i}`, role: "assistant", model: "claude-opus-5-5", content: [content],
    usage: { input_tokens: 10, cache_creation_input_tokens: 200, cache_read_input_tokens: 3000, cache_creation: { ephemeral_1h_input_tokens: 100, ephemeral_5m_input_tokens: 100 }, output_tokens: output } } });
  return [line("user", { message: { role: "user", content: ASK } }), line("attachment", { attachment: { type: "date" } }), reply({ type: "thinking", thinking: "Fold twice" }, 1), reply({ type: "text", text: ANSWER }, 40)];
}));

const codex = lines(
  { timestamp: iso(Date.UTC(2026, 0, 1, 9)), type: "session_meta", payload: { id: "s1", session_id: "s1", cwd: "C:\\boats", cli_version: "0.167.1" } },
  turns(5, (i, ms) => {
    const usage = { input_tokens: 1000, cached_input_tokens: 600, output_tokens: 50, reasoning_output_tokens: 20, total_tokens: 1050 };
    const line = (type: string, payload: object) => ({ timestamp: iso(ms), ordinal: i, type, payload });
    return [
      line("turn_context", { turn_id: `turn-${i}`, model: "gpt-6-astra", cwd: "C:\\boats" }),
      line("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: ASK }] }),
      line("response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text: ANSWER }] }),
      line("token_usage_record", { turn_id: `turn-${i}`, response_id: `resp-${i}`, usage }),
      line("event_msg", { type: "token_count", info: { last_token_usage: usage, total_token_usage: { ...usage, total_tokens: 1050 * (i + 1) } } }),
    ];
  }),
);

const muse = lines(turns(6, (i, ms) => {
  const line = (n: number, payload_type: string, payload: object) => ({ schema_version: 1, id: `rec-${i}-${n}`, stream: { kind: "session", id: "s1" }, sequence: i * 4 + n, recorded_at: ms * 1000, payload_type, payload });
  const usage = { input_tokens: 2000, cache_read_tokens: 1500, cached_tokens: 1500, output_tokens: 80, reasoning_tokens: 30 };
  return [
    line(0, "runtime.session.metadata", { record: { workspace_root: "/boats", model_id: "muse-spark-1.3" } }),
    line(1, "runtime.session", { kind: "run", event: { kind: "message_added", text: ANSWER } }),
    line(2, "runtime.session", { kind: "run", event: { kind: "model_completed", model: "muse-spark-1.3", usage } }),
    line(3, "runtime.session", { kind: "run", event: { kind: "goal_usage_attribution", record: { quantity: usage } } }),
  ];
}));

const grok = lines(turns(4, (i, ms) => {
  const line = (n: number, method: string, update: object) => ({ timestamp: ms / 1000, method, params: { sessionId: "s1", update, _meta: { eventId: `s1-${i * 5 + n}`, agentTimestampMs: ms + n } } });
  const text = (kind: string, words: string) => ({ sessionUpdate: kind, content: { type: "text", text: words } });
  return [
    line(0, "session/update", text("user_message_chunk", ASK)), line(1, "session/update", text("agent_thought_chunk", "Fold twice")), line(2, "session/update", text("agent_message_chunk", ANSWER)),
    line(3, "_x.ai/session/update", { sessionUpdate: "hook_execution", event_name: "stop", runs: [] }),
    line(4, "_x.ai/session/update", { sessionUpdate: "turn_completed", usage: { modelUsage: { "grok-4.7": { inputTokens: 900, cachedReadTokens: 700, cacheCreationTokens: 0, outputTokens: 60, reasoningTokens: 10 } } } }),
  ];
}));

const kimi = lines({ type: "metadata", created_at: Date.UTC(2026, 0, 1, 9) }, turns(5, (_, ms) => {
  const line = (type: string, extra: object) => ({ type, agentId: "main", time: ms, ...extra });
  const usage = { inputOther: 300, inputCacheRead: 500, inputCacheCreation: 0, output: 70 };
  return [
    line("turn.prompt", { prompt: ASK }), line("context.append_loop_event", { event: { type: "step.end", usage } }), line("agent.message.appended", { message: { role: "assistant", content: ANSWER, usage } }),
    line("usage.record", { model: "kimi-code/k3", usageScope: "turn", usage }), line("usage.record", { model: "kimi-code/k3", usageScope: "session", usage }),
  ];
}));

const pi = lines(
  { type: "session", version: 3, id: "s1", timestamp: iso(Date.UTC(2026, 0, 1, 9)), cwd: "C:\\boats" }, { type: "model_change", id: "m1", parentId: null, provider: "openrouter", modelId: "example/model-a" },
  turns(7, (i, ms) => {
    const line = (id: string, message: object) => ({ type: "message", id: `${id}${i}`, timestamp: iso(ms), message: { timestamp: ms, ...message } });
    const usage = { input: 400, output: 90, cacheRead: 800, cacheWrite: 0, reasoning: 30, totalTokens: 1290 };
    return [
      line("u", { role: "user", content: [{ type: "text", text: ASK }] }),
      line("a", { role: "assistant", content: [{ type: "text", text: ANSWER }], model: "example/model-a", responseId: `gen-${i}`, usage }),
      line("t", { role: "toolResult", toolName: "fold", content: [], isError: false }),
    ];
  }),
);

const hermes = `
create table sessions (id text primary key, source text, model text, started_at real, cwd text, title text);
create table messages (id integer primary key, session_id text, role text, content text, timestamp real);
create table session_model_usage (session_id text, model text, billing_provider text, billing_base_url text, billing_mode text, task text, api_call_count integer,
  input_tokens integer, output_tokens integer, cache_read_tokens integer, cache_write_tokens integer, reasoning_tokens integer, first_seen real, last_seen real);
insert into sessions values ('s1', 'cli', 'example/model-a', 1767258000, 'C:\\boats', 'Paper boats');
insert into messages values (1, 's1', 'user', '${ASK}', 1767258000), (2, 's1', 'assistant', '${ANSWER}', 1767258060);
insert into session_model_usage values
  ('s1', 'example/model-a', 'openrouter', '', '', '', 3, 500, 100, 2000, 300, 40, 1767258000, 1767258060.5),
  ('s1', 'example/model-a', 'openrouter', '', '', 'title', 1, 20, 5, 0, 0, 0, 1767258000, 1767258010);
`;

export const SAMPLES: Sample[] = [
  { tool: "claude", version: "2.1.322", text: claude }, { tool: "codex", version: "0.167.1", text: codex }, { tool: "muse", version: "1.4.15", text: muse },
  { tool: "grok", version: "1.0.77", text: grok }, { tool: "kimi", version: "2.4.1", text: kimi }, { tool: "hermes", version: "0.22.7", text: hermes }, { tool: "pi", version: "1.10.0", text: pi },
];
