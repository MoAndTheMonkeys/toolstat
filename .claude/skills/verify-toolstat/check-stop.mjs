#!/usr/bin/env node
// Self-check for `drive.mjs stop`: a run whose saved start time does not match its live pid is refused.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url)), REPO = resolve(HERE, "../../..");
const RUN = `check-stop-${process.pid}`, RUN_DIR = join(REPO, ".verify", "runs", RUN);
const stranger = spawn(join(process.env.SystemRoot || "C:\\Windows", "System32", "PING.EXE"), ["-n", "60", "127.0.0.1"], { stdio: "ignore" });
await new Promise((ok, fail) => { stranger.once("spawn", ok); stranger.once("error", fail); });
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? "PASS" : "FAIL"} ${what}`); if (!ok) failed++; };
try {
  mkdirSync(RUN_DIR, { recursive: true });
  writeFileSync(join(RUN_DIR, "state.json"), JSON.stringify({ run: RUN, pid: stranger.pid, pidStart: "1", port: 1, data: join(RUN_DIR, "data") }));
  const r = spawnSync(process.execPath, [join(HERE, "drive.mjs"), "stop", "--run", RUN], { encoding: "utf8" });
  check(r.status === 1, `stop exits 1 on a pid whose start time differs (got ${r.status})`);
  let alive = true;
  try { process.kill(stranger.pid, 0); } catch { alive = false; }
  check(alive, "the stranger process is still running");
  check(existsSync(join(RUN_DIR, "state.json")), "the run folder is kept");
  check(/start time/.test(r.stderr) && /[Nn]othing was killed/.test(r.stderr), `stop says why: ${r.stderr.trim()}`);
  check(!/"stopped"/.test(r.stdout), "stop does not print stopped");
} finally {
  stranger.kill();
  rmSync(RUN_DIR, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
