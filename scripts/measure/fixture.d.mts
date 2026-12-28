export const FIXTURE_TOOLS: string[];
export function fixtureEnv(dir: string): { TOOLSTAT_MADE_UP_HOME: string };
type Run = { app: string; seed: string; home: string | null };
export function planRun(asked: { app?: string; seed?: string; env?: string }, saved?: { app: string; seed: string; home?: string | null } | null): Run;
export function fixtureSettings(dir: string, manifest: { folders: Record<string, string> }): { folders: { path: string; kind: string; enabled: boolean }[]; seenFolders: string[] };
