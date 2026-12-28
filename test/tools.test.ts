import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readClaudeLimits } from "../src/main/limits/claude";
import { readKimiLimits } from "../src/main/limits/kimi";
import { ageState } from "../src/main/limits/read";
import { signInLine, signInScript } from "../src/main/sign-in";
import { findTool, folderCandidates, locate, seenTool } from "../src/main/tools";
import { mergeEnv, parseEnv, readUserEnv } from "../src/main/user-env";

const win = process.platform === "win32";
let home: string, keep: NodeJS.ProcessEnv;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "toolstat-tools-")); keep = { ...process.env };
  for (const k of ["NVM_DIR", "NVM_SYMLINK", "XDG_DATA_HOME", "XDG_CONFIG_HOME", "CODEX_HOME"]) delete process.env[k];
  Object.assign(process.env, { HOME: home, USERPROFILE: home, APPDATA: join(home, "roaming"), LOCALAPPDATA: join(home, "local") });
});
afterEach(() => { for (const k of Object.keys(process.env)) delete process.env[k]; Object.assign(process.env, keep); rmSync(home, { recursive: true, force: true, maxRetries: 5 }); });

/** A stand-in command that writes a line to `ran` when it is started, then answers with `version`, or fails without one. */
function put(dir: string, name: string, version: string | null): string {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, win ? `${name}.cmd` : name), ran = join(home, "ran");
  writeFileSync(file, win ? `@echo off\r\necho ${name}>>"${ran}"\r\n${version ? `echo ${name} ${version}` : "exit /b 1"}\r\n` : `#!/bin/sh\necho ${name} >> "${ran}"\n${version ? `echo "${name} ${version}"` : "exit 1"}\n`);
  chmodSync(file, 0o755);
  return file;
}
const ran = () => { try { return readFileSync(join(home, "ran"), "utf8"); } catch { return ""; } };
const setPath = (...dirs: string[]) => { for (const k of Object.keys(process.env)) if (k.toUpperCase() === "PATH") delete process.env[k]; process.env.PATH = [...dirs, ...(win ? [join(keep.SystemRoot ?? "C:\\Windows", "System32")] : ["/bin", "/usr/bin"])].join(delimiter); };

describe("finding a tool", () => {
  it.runIf(win)("finds the Windows Codex desktop app's versioned command without a terminal PATH", async () => {
    setPath();
    const path = put(join(home, "local", "OpenAI", "Codex", "bin", "1234abcd5678ef01"), "codex", "0.180.0");
    expect(await findTool("codex")).toMatchObject({ path, version: "0.180.0" });
  });
  it("before Start only looks at names: a tool is found and nothing is run", () => {
    const at = put(join(home, "a"), "kimi", "1.0.0");
    setPath(join(home, "a"));
    expect(seenTool("kimi")).toEqual({ tool: "kimi", found: true, path: at, version: null });
    expect(seenTool("hermes")).toEqual({ tool: "hermes", found: false, path: null, version: null });
    folderCandidates();
    expect(ran()).toBe("");
  });
  it("picks the newest copy that answers, not PATH's first", async () => {
    put(join(home, "broken"), "kimi", null); put(join(home, "old"), "kimi", "0.9.0");
    const best = put(join(home, ".volta", "bin"), "kimi", "0.163.0");
    if (win) put(join(home, "local", "Volta", "bin"), "kimi", "0.163.0");
    setPath(join(home, "broken"), join(home, "old"));
    expect(await findTool("kimi")).toEqual({ tool: "kimi", found: true, path: win ? join(home, "local", "Volta", "bin", "kimi.cmd") : best, version: "0.163.0" });
  });
  it("still finds a tool whose copies give no version", async () => {
    const at = put(join(home, "broken"), "kimi", null);
    setPath(join(home, "broken"));
    expect(await findTool("kimi")).toEqual({ tool: "kimi", found: true, path: at, version: null });
  });
  it("looks in version managers' folders beside PATH", () => {
    setPath();
    const at = win ? put(join(home, "roaming", "fnm", "node-versions", "v24.1.0", "installation"), "claude", "1.0.0") : put(join(home, ".nvm", "versions", "node", "v24.1.0", "bin"), "claude", "1.0.0");
    expect(locate("claude")).toEqual([at]);
  });
  it.runIf(win)("finds a quoted Windows PATH entry with spaces, an ampersand and non-English letters", async () => {
    const dir = join(home, "R&D équipe");
    const path = put(dir, "kimi", "2.3.2");
    setPath('"' + dir + '"');
    expect(await findTool("kimi")).toMatchObject({ path, version: "2.3.2" });
  });
});

describe("the person's own variables", () => {
  it("reads marked lines alone, keeps what the app already has, and joins both PATHs", () => {
    const read = parseEnv(["Welcome back", "toolstat-env:PATH=/usr/bin", "toolstat-env:PATH=/opt/x", "toolstat-env:CODEX_HOME=/c=1", "toolstat-env:HTTPS_PROXY=http://p:1", "toolstat-env:XAI_API_KEY="].join("\n"));
    expect(read).toEqual({ PATH: ["/usr/bin", "/opt/x"], CODEX_HOME: ["/c=1"], HTTPS_PROXY: ["http://p:1"] });
    const env: NodeJS.ProcessEnv = { Path: ["/app", "/usr/bin"].join(delimiter), HTTPS_PROXY: "http://own:2" };
    mergeEnv(env, read, true);
    expect(env).toEqual({ Path: ["/app", "/usr/bin", "/opt/x"].join(delimiter), HTTPS_PROXY: "http://own:2", CODEX_HOME: "/c=1" });
    mergeEnv(env, { PATH: ["/first"] }, false);
    expect(env.Path!.split(delimiter)[0]).toBe("/first");
  });
});

describe.skipIf(win)("a login shell that does not finish", () => {
  const shell = (body: string) => { const f = join(home, "shell"); writeFileSync(f, `#!/bin/sh\n${body}\n`); chmodSync(f, 0o755); process.env.SHELL = f; };
  it("is killed when it hangs and ignores SIGTERM, and the app's own variables stay", async () => {
    shell("trap '' TERM\nsleep 20\nsleep 20");
    setPath(join(home, "a"));
    const path = process.env.PATH, t = Date.now();
    await readUserEnv(300);
    expect(Date.now() - t).toBeLessThan(5000);
    expect(process.env.PATH).toBe(path);
  }, 15_000);
  it("gets the end of input when it asks a question", async () => {
    shell("read -r a\nprintf 'toolstat-env:CODEX_HOME=/asked\\n'");
    await readUserEnv(3000);
    expect(process.env.CODEX_HOME).toBe("/asked");
  }, 15_000);
});

describe("a tool's old version and its sign-in", () => {
  it("blames the version only for a reply that can't be read, and only when it is older than the oldest read live", () => {
    expect(ageState("codex", { kind: "unrecognised", detail: "x" }, "0.99.0")).toEqual({ kind: "old-version", detail: "Version 0.99.0 can't report its limits; 0.163.0 and newer can." });
    for (const [state, v] of [[{ kind: "unrecognised", detail: "x" }, "0.163.0"], [{ kind: "unrecognised", detail: "x" }, null], [{ kind: "error", detail: "offline" }, "0.1.0"], [{ kind: "signed-out", detail: "x" }, "0.1.0"]] as const) expect(ageState("codex", state, v)).toBe(state);
  });
  it("an offline old version is not blamed, and one that doesn't know the command is", async () => {
    const at = join(__dirname, "fakes", win ? "claude.cmd" : "claude");
    process.env.PATH = keep.PATH ?? keep.Path;
    process.env.FAKE_MODE = "offline";
    expect(ageState("claude", (await readClaudeLimits(at, home)).state, "2.1.303").kind).toBe("error");
    const old = join(home, win ? "kimi.cmd" : "kimi");
    writeFileSync(old, win ? "@echo error: unknown command 'web' 1>&2\r\n@exit /b 1\r\n" : "#!/bin/sh\necho \"error: unknown command 'web'\" >&2\nexit 1\n");
    chmodSync(old, 0o755);
    expect(ageState("kimi", (await readKimiLimits(old, home)).state, "1.9.0").kind).toBe("old-version");
  });
  it.runIf(win)("signs in from a folder whose name holds cmd.exe's own characters", () => {
    const dir = join(home, "R&D ^ 50%OS%"), file = join(dir, "claude.cmd");
    mkdirSync(dir);
    writeFileSync(file, '@echo %*>"%~dp0done"\r\n');
    // The same line in a hidden console instead of a window.
    spawnSync(process.env.ComSpec!, [signInLine("claude", file).replace('Claude Code" cmd', 'Claude Code" /b /wait cmd')], { cwd: dir, windowsVerbatimArguments: true, windowsHide: true, timeout: 10_000 });
    expect(readFileSync(join(dir, "done"), "utf8").trim()).toBe("auth login");
  });
  it("opens the tool's own sign-in command, for the folder asked about", () => {
    expect(signInScript("codex", "/o'k/codex", "/h/second")).toContain("export CODEX_HOME='/h/second'\nif '/o'\\''k/codex' login; then exit 0; fi");
    expect(signInScript("codex", "/x/codex")).toContain("unset CODEX_HOME\n");
  });
});
