import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const MANIFEST = ".toolstat-fixture.json";

/** The fixture's manifest; null when the folder holds none, so a real home is never used as a fixture. */
export function readFixture(dir) {
  const file = join(resolve(dir), MANIFEST);
  if (!existsSync(file)) return null;
  const m = JSON.parse(readFileSync(file, "utf8"));
  if (!m.folders) throw new Error(`${dir} was made by ${m.generator ?? "an older gen-history.py"}, which names no folders; regenerate it`);
  return m;
}

/** Makes the fixture the run's home: the app then looks at no folder, variable or tool of this computer (madeUpHome in src/main/tools.ts). */
export const fixtureEnv = (dir) => ({ TOOLSTAT_MADE_UP_HOME: resolve(dir) });

const homeOf = (seed, env) => (seed?.startsWith("fixture:") ? resolve(seed.slice("fixture:".length)) : env ? resolve(env) : null);

/**
 * What a launch runs: the app, the seed and the made-up home (null: the person's own computer). A restart takes all three
 * from the run it reopens, and is refused when asked for another home: the saved folders and hub would stay.
 */
export function planRun({ app, seed, env }, saved = null) {
  if (!saved) return { app: app ?? "installed", seed: seed ?? "fresh", home: homeOf(seed, env) };
  if (saved.home === undefined && !saved.seed.startsWith("fixture:")) throw new Error("this run was saved by an older version, which did not note whether it was on made-up data, so it can't be restarted: start a new --run");
  const was = saved.home ?? homeOf(saved.seed), asked = seed || env ? homeOf(seed, env) : was;
  if (asked !== was) throw new Error(`this run ${was ? `is on made-up data (${was})` : "reads this computer"}, so a restart can't ${asked ? `use ${asked}` : "read this computer"}: its saved folders and hub would stay. Launch a new --run instead`);
  return { app: app ?? saved.app, seed: saved.seed, home: was };
}

/** Every tool Toolstat reads (TOOL_IDS in src/shared/types.ts; test/fixture-settings.test.ts keeps them equal). */
export const FIXTURE_TOOLS = ["claude", "codex", "muse", "grok", "kimi", "opencode", "hermes", "pi", "antigravity"];

/** First run done, and only the fixture's history folders allowed. Every tool counts as offered already, so no other folder is added ticked. */
export const fixtureSettings = (dir, manifest) => ({
  folders: Object.entries(manifest.folders).map(([kind, rel]) => ({ path: join(resolve(dir), rel), kind, enabled: true })),
  seenFolders: FIXTURE_TOOLS.map((kind) => `${kind}|`),
});
