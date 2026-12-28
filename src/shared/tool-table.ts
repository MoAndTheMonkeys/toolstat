// Every tool Toolstat knows, one row each. The lists the app needs are derived from it, so adding a tool is a row
// here, its logo (renderer logos/<id>.svg), its history reader (main/history) and, with plan limits, its limits
// reader (main/limits/read.ts). test/tool-table.test.ts fails when a list of tools appears anywhere else.

/**
 * Folder patterns: `~` is the home folder; `{data}`, `{config}` and `{local}` the system's data, app-settings and local
 * app-data folders; `{home}` each folder the tool keeps its own files in; a leading `$NAME` that variable's folder;
 * `*` any one folder name; `mac:` a pattern for the Mac only.
 */
interface Tool {
  name: string;
  /** The name in a colour swatch or a tight row. */
  short: string;
  company: string;
  color: string;
  /** Models with a colour of their own; the first match wins. */
  models?: [RegExp, string][];
  /** Models of this company, by name. */
  family?: RegExp;
  command: string;
  /** Extra variables for every run: they keep a check from starting the tool's updater. */
  quiet?: Record<string, string>;
  /** Variables the tool takes its sign-in or address from, handed on from the person's shell. */
  env?: string[];
  /** The variable that moves the tool's own folder, and with it its sign-in. */
  homeVar?: string;
  /** The tool's own folder: one pattern, or Windows' and then every other system's. */
  home: string | [win: string, other: string];
  history: string[];
  /** The history files' names. */
  file: RegExp;
  /** Files or folders in the tool's own folder that say it holds a sign-in. Checked by name, never opened. */
  signIn?: string[];
  /** Install folders of this tool alone, looked in after PATH. */
  bins?: string[];
  install: string;
  /** Arguments that sign in and update, as the tool's own --help states them. */
  login?: string;
  update?: string;
  /** How a tool without an update command updates. */
  updates?: string;
  /** Present when Toolstat reads its plan limits: the oldest version they were read from live. */
  limits?: { since: string };
  /** The tool's name in a CLIProxyAPI hub's account list. */
  hub?: string;
  /** Its local limits carry no account, so they are read only while the hub lists none of its accounts. */
  hubFirst?: true;
  /** History in SQLite databases, read in rows, rather than session files read in lines. */
  db?: true;
  /** Runs other companies' models: a model it runs keeps the colour of its own name. */
  harness?: true;
  /** One record sums several model calls, so its size and price tier are not one call's. */
  sums?: true;
  /** Added after 0.5.92, whose settings file did not record which folders had been offered. */
  late?: true;
}

const table = {
  claude: {
    name: "Claude Code", short: "Claude", company: "Anthropic", color: "#EA7A3B",
    models: [[/fable/i, "#C2410C"], [/opus/i, "#EA7A3B"], [/sonnet/i, "#F4A261"], [/haiku/i, "#F9C784"]], family: /claude/i,
    command: "claude", env: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"],
    homeVar: "CLAUDE_CONFIG_DIR", home: "~/.claude", history: ["{home}/projects", "~/.config/claude/projects"], file: /^(?!(updates|wire|session)\.jsonl$|rollout-|\d{4}-\d\d-\d\dT[\d-]+Z_).+\.jsonl$/,
    signIn: [".claude.json", ".credentials.json"], bins: ["{local}/Programs/claude", "~/.claude/local"],
    install: "https://code.claude.com/docs/en/setup", login: "auth login", update: "update", limits: { since: "2.1.304" }, hub: "claude",
  },
  codex: {
    name: "Codex", short: "Codex", company: "OpenAI", color: "#2F5BD8",
    models: [[/\bastra\b/i, "#2F5BD8"], [/\bsol\b/i, "#6FA8FF"], [/\bluna\b/i, "#9CC3FF"]], family: /gpt|\bo\d/i,
    command: "codex", env: ["OPENAI_API_KEY"],
    homeVar: "CODEX_HOME", home: "~/.codex", history: ["{home}/sessions", "{home}/archived_sessions", "{config}/orca/codex-runtime-home/home/sessions", "{config}/orca/codex-accounts/*/home/sessions"], file: /^rollout-.*\.jsonl$/,
    signIn: ["auth.json"], bins: ["{local}/Programs/OpenAI/Codex/bin", "{local}/Programs/codex", "{local}/OpenAI/Codex/bin/*"],
    install: "https://learn.chatgpt.com/docs/codex/cli", login: "login", update: "update", limits: { since: "0.163.0" }, hub: "codex",
  },
  muse: {
    name: "Muse Code", short: "Muse", company: "Meta", color: "#12B886",
    models: [[/wonder-full/i, "#12B886"], [/wonder/i, "#51CF9E"], [/spark/i, "#A3E9C9"]], family: /muse/i,
    command: "muse", quiet: { MUSE_NO_AUTO_UPDATE: "1" }, env: ["META_API_KEY"],
    home: "{data}/muse", history: ["{home}/sessions", "mac:~/Library/Application Support/muse/sessions"], file: /^session\.jsonl$/,
    bins: ["{local}/Programs/muse"],
    install: "https://dev.meta.ai/docs/muse-code", login: "login", updates: "Muse updates itself when you open it.", limits: { since: "1.4.13" },
  },
  grok: {
    name: "Grok", short: "Grok", company: "xAI", color: "#94A3B8", family: /grok/i,
    command: "grok", quiet: { GROK_DISABLE_AUTOUPDATER: "1" }, env: ["XAI_API_KEY"],
    homeVar: "GROK_HOME", home: "~/.grok", history: ["{home}/sessions"], file: /^updates\.jsonl$/,
    signIn: ["auth.json"], bins: ["~/.grok/bin"],
    install: "https://docs.x.ai/build/overview", login: "login", update: "update", limits: { since: "1.0.70" }, hub: "xai", sums: true,
  },
  kimi: {
    name: "Kimi Code", short: "Kimi", company: "Moonshot AI", color: "#F2C94C", family: /kimi/i,
    command: "kimi", quiet: { KIMI_CODE_NO_AUTO_UPDATE: "1" },
    homeVar: "KIMI_CODE_HOME", home: "~/.kimi-code", history: ["{home}/sessions"], file: /^wire\.jsonl$/,
    signIn: ["credentials"], bins: ["~/.kimi-code/bin"],
    install: "https://moonshotai.github.io/kimi-code/", login: "login", update: "upgrade", limits: { since: "2.3.2" }, hub: "kimi",
  },
  opencode: {
    name: "OpenCode", short: "OpenCode", company: "OpenCode", color: "#22D3EE",
    command: "opencode", home: "{data}/opencode", history: ["{home}"], file: /^opencode\.db(-wal)?$/,
    install: "https://opencode.ai/docs", db: true, harness: true,
  },
  hermes: {
    name: "Hermes Agent", short: "Hermes", company: "Nous Research", color: "#E879F9",
    command: "hermes", homeVar: "HERMES_HOME", home: ["{local}/hermes", "~/.hermes"], history: ["{home}"], file: /^state\.db(-wal)?$/, bins: ["{local}/hermes/bin"],
    install: "https://hermes-agent.nousresearch.com/docs", db: true, harness: true, sums: true,
  },
  pi: {
    name: "Pi", short: "Pi", company: "Earendil Works", color: "#F09082",
    command: "pi", homeVar: "PI_CODING_AGENT_DIR", home: "~/.pi/agent", history: ["$PI_CODING_AGENT_SESSION_DIR", "{home}/sessions"], file: /\.jsonl$/,
    install: "https://pi.dev", harness: true, late: true,
  },
  antigravity: {
    name: "Antigravity", short: "Antigravity", company: "Google", color: "#84CC16",
    // T3 Code runs agy with a home of agy's own for each profile, and agy keeps those conversations there.
    command: "agy", home: "~/.gemini/antigravity-cli", history: ["{home}/conversations", "~/.t3/userdata/providers/antigravity/*/antigravity-acp/conversations"], file: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.db$/,
    bins: ["{local}/agy/bin"],
    install: "https://antigravity.google/docs/getting-started/", login: "login", update: "update", limits: { since: "1.5.25" }, hub: "antigravity", hubFirst: true, db: true, harness: true, late: true,
  },
} as const satisfies Record<string, Readonly<Omit<Tool, "models" | "env" | "home" | "history" | "signIn" | "bins">> & {
  models?: readonly (readonly [RegExp, string])[]; env?: readonly string[]; home: string | readonly [string, string]; history: readonly string[]; signIn?: readonly string[]; bins?: readonly string[];
}>;

type Table = typeof table;
type With<K extends string> = { [T in keyof Table]: Table[T] extends Record<K, unknown> ? T : never }[keyof Table];
export type ToolId = keyof Table;
/** The tools whose plan limits Toolstat reads. */
export type LimitToolId = With<"limits">;
/** The tools whose accounts a CLIProxyAPI hub can read limits for. */
export type HubTool = With<"hub">;

export const TOOLS = table as unknown as Record<ToolId, Tool>;
export const TOOL_IDS = Object.keys(table) as ToolId[];
const names = <T>(of: (t: Tool) => T) => Object.fromEntries(TOOL_IDS.map((t) => [t, of(TOOLS[t])])) as Record<ToolId, T>;
export const TOOL_NAMES = names((t) => t.name);
export const LIMIT_TOOLS = TOOL_IDS.filter((t): t is LimitToolId => !!TOOLS[t].limits);
export const hasLimits = (t: ToolId): t is LimitToolId => !!TOOLS[t].limits;
export const DB_TOOLS: ReadonlySet<ToolId> = new Set(TOOL_IDS.filter((t) => TOOLS[t].db));

/** A tool's command line as a person types it: "codex login". */
export const commandLine = (t: ToolId, args: string) => `${TOOLS[t].command} ${args}`;

/** Compares two dotted versions number by number. */
export function compareVersions(a: string, b: string): number {
  const x = a.split(/[.-]/).map((n) => parseInt(n, 10) || 0), y = b.split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}
