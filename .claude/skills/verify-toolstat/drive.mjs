#!/usr/bin/env node
// Drive a private Toolstat instance over the DevTools protocol: launch, doctor, look, click, key, shot, stop.
// Each instance has its own data folder (TOOLSTAT_DATA_DIR) and single-instance lock, so it runs beside the
// installed app without touching it. State for a run lives in .verify/runs/<run>/; evidence in .verify/evidence/<run>/.
// Runs on Windows, macOS and Linux (see SKILL.md for the session variables a Linux run over ssh needs).
//
//   node drive.mjs launch [--run NAME] [--app installed|source|<path to exe>] [--port 9455] [--seed fresh|ready|fixture:<dir>] [--place x,y,w,h] [--restart]
//   node drive.mjs doctor  [--run NAME]
//   node drive.mjs look    [--run NAME]                 page, headings, buttons and alerts as JSON
//   node drive.mjs eval    [--run NAME] "<js>"          read-only checks in the page; returns the value as JSON
//   node drive.mjs click   [--run NAME] "<text|css:selector>"   a real mouse click at the element's centre
//   node drive.mjs key     [--run NAME] <Key> [--alt|--ctrl|--shift]   e.g. key Digit2, key Escape, key Comma --ctrl
//   node drive.mjs type    [--run NAME] "<text>"         types into the focused field (click it first)
//   node drive.mjs type    [--run NAME] --env NAME       types that variable's value; prints only its length
//   node drive.mjs shot    [--run NAME] <name>           PNG into the run's evidence folder
//   node drive.mjs stop    [--run NAME] [--keep-data]    kills only the process this run started; evidence stays
//   node drive.mjs record  [--run NAME] <name> [--seconds 30]   MP4 of the page into the run's evidence folder (needs ffmpeg)
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PAINT_WHEN_COVERED, paintsWithin } from "../../../scripts/measure/cdp.mjs";
import { fixtureEnv, fixtureSettings, planRun, readFixture } from "../../../scripts/measure/fixture.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const argv = process.argv.slice(2);
const cmd = argv.shift();
const flag = (k) => { const i = argv.indexOf(`--${k}`); if (i < 0) return undefined; const v = argv[i + 1]; argv.splice(i, v === undefined || v.startsWith("--") ? 1 : 2); return v === undefined || v.startsWith("--") ? true : v; };
const die = (m) => { console.error(m); process.exit(1); };
const RUN = flag("run") || "default";
// launch and stop delete the run's folder, so a name like ".." would delete all of .verify.
if (typeof RUN !== "string" || !/^[\w.-]+$/.test(RUN) || /^\.+$/.test(RUN)) die("--run needs a name of letters, digits, '.', '-' or '_', not only dots");
const RUN_DIR = join(REPO, ".verify", "runs", RUN), EVIDENCE = join(REPO, ".verify", "evidence", RUN), STATE = join(RUN_DIR, "state.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const state = () => existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : die(`no run "${RUN}": launch it first`);
const TASKKILL = join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
const WIN = process.platform === "win32", MAC = process.platform === "darwin";
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
// PIDs are reused once a process exits, so the run's process is its PID and its start time together. Linux reads the
// start in clock ticks since boot (/proc/<pid>/stat), which a clock change does not move; ps gives it on the Mac.
const started = (pid) => {
  try {
    if (WIN) return execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", `(Get-Process -Id ${Number(pid)} -ErrorAction Stop).StartTime.ToFileTimeUtc()`], { encoding: "utf8" }).trim() || null;
    if (!MAC) { const st = readFileSync(`/proc/${Number(pid)}/stat`, "utf8"); return st.slice(st.lastIndexOf(") ") + 2).split(" ")[19] || null; }
    return execFileSync("ps", ["-o", "lstart=", "-p", String(Number(pid))], { encoding: "utf8" }).trim() || null;
  } catch { return null; }
};
// The run's whole tree. Windows: taskkill. Elsewhere the app runs in its own process group: asked to quit first, so
// Chromium removes its profile lock (a killed app leaves it, and the next start on that folder hangs), then killed;
// then this user's processes Chromium started for the run's data folder (--user-data-dir, or the crash handler's
// --database), which can leave the group. Once none is left, the stale lock is removed.
const killTree = (pid, data, gone = () => !alive(pid)) => {
  if (WIN) { try { execFileSync(TASKKILL, ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* already gone */ } return; }
  const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  try { process.kill(-pid, "SIGTERM"); } catch { /* already gone */ }
  for (let i = 0; i < 40 && !gone(); i++) pause(125);
  try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ }
  if (!data) return;
  const esc = data.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = `--user-data-dir=${esc}( |$)|--database=${esc}/Crashpad( |$)`, mine = ["-U", String(process.getuid()), "-f", "--", pattern];
  // pgrep: 0 some, 1 none, anything else unknown, which keeps the lock.
  const left = () => { try { execFileSync("pgrep", mine, { stdio: "ignore" }); return true; } catch (e) { return e.status === 1 ? false : null; } };
  try { execFileSync("pkill", ["-KILL", ...mine], { stdio: "ignore" }); } catch { /* none left */ }
  for (let i = 0; i < 80 && left() !== false; i++) pause(125);
  if (left() === false) for (const f of ["SingletonLock", "SingletonSocket", "SingletonCookie"]) rmSync(join(data, f), { force: true });
};
const ours = (s) => !!s.pidStart && alive(s.pid) && started(s.pid) === s.pidStart;
const refuseUnknown = (s) => { if (!s.pidStart && alive(s.pid)) die(`run "${RUN}" has no recorded start time and pid ${s.pid} is running, so it may be another program. Check that pid, then delete ${RUN_DIR} by hand.`); };

async function page(port) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(3000) })).json();
  const p = list.find((x) => x.type === "page");
  if (!p) throw new Error("no page target");
  return p;
}
/** One DevTools session; every request has a 30 s deadline so a hung page fails instead of waiting forever. */
async function session(port) {
  const ws = new WebSocket((await page(port)).webSocketDebuggerUrl);
  await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = () => fail(new Error("DevTools connect failed")); });
  let id = 0, onEvent = () => {}; const pending = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.method) return onEvent(d.method, d.params); const p = pending.get(d.id); if (p) { pending.delete(d.id); d.error ? p.fail(new Error(d.error.message)) : p.ok(d.result); } };
  const send = (method, params = {}) => new Promise((ok, fail) => {
    const n = ++id, t = setTimeout(() => { pending.delete(n); fail(new Error(`${method}: no answer in 30 s`)); }, 30_000);
    pending.set(n, { ok: (v) => { clearTimeout(t); ok(v); }, fail: (e) => { clearTimeout(t); fail(e); } });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  const ev = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`in page: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result.value;
  };
  return { send, ev, on: (f) => { onEvent = f; }, close: () => ws.close() };
}
const withSession = async (fn) => { const s = await session(state().port); try { return await fn(s); } finally { s.close(); } };

// What the person sees: which screen, its headings, its buttons and any alert. Used by launch to tell "ready".
const LOOK = `(() => {
  const vis = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
  const txt = (s) => [...document.querySelectorAll(s)].filter(vis).map((e) => (e.getAttribute("aria-label") || e.innerText || "").trim().replace(/\\s+/g, " ")).filter(Boolean);
  const screen = document.querySelector(".boot") ? "booting" : document.querySelector(".onboard") ? "onboarding" : document.querySelector('nav.bar[aria-label="Pages"]') ? "shell" : "unknown";
  return { screen, title: document.title, current: txt('nav.bar [aria-current="page"]')[0] ?? null,
    headings: txt("h1,h2,h3").slice(0, 30), buttons: txt("button").slice(0, 60), alerts: txt('[role="alert"],[role="status"],.toast') };
})()`;

async function launch() {
  if (existsSync(STATE)) { const s = state(); if (ours(s)) die(`run "${RUN}" is already up (pid ${s.pid}); stop it or pick another --run`); refuseUnknown(s); }
  const port = Number(flag("port") || 9455), askedApp = flag("app"), askedSeed = flag("seed"), restart = flag("restart");
  if (askedApp === true) die("--app must be installed, source or a path");
  if (askedSeed !== undefined && !(["fresh", "ready"].includes(askedSeed) || /^fixture:./.test(askedSeed))) die("--seed must be fresh, ready or fixture:<dir>");
  const { app, seed, home } = planRun({ app: askedApp, seed: askedSeed, env: process.env.TOOLSTAT_MADE_UP_HOME }, restart ? state() : null);
  try { await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1000) }); die(`port ${port} is already in use; pick another --port`); } catch { /* free */ }
  const fixture = seed.startsWith("fixture:") ? home : null, manifest = fixture && readFixture(fixture);
  if (fixture && !manifest) die(`${fixture} is not a gen-history.py fixture (no .toolstat-fixture.json); refusing to seed from it`);
  let exe, args;
  if (app === "installed") {
    exe = WIN ? join(process.env.LOCALAPPDATA, "Programs", "toolstat", "Toolstat.exe") : MAC ? "/Applications/Toolstat.app/Contents/MacOS/Toolstat" : "/opt/Toolstat/toolstat";
    args = [];
  }
  else if (app === "source") {
    if (!existsSync(join(REPO, "out", "main", "index.js"))) die("no build: run `pnpm build` first");
    exe = join(REPO, "node_modules", "electron", "dist", WIN ? "electron.exe" : MAC ? "Electron.app/Contents/MacOS/Electron" : "electron"); args = [REPO];
    if (!existsSync(exe)) die("Electron binary missing: run `node node_modules/electron/install.js`");
  } else { exe = resolve(app); args = []; }
  if (!existsSync(exe)) die(`no app at ${exe}`);
  // --restart keeps the data folder a "stop --keep-data" left, with that run's app and home, to check what survives a restart.
  if (!restart) rmSync(RUN_DIR, { recursive: true, force: true });
  const data = join(RUN_DIR, "data");
  mkdirSync(data, { recursive: true }); mkdirSync(EVIDENCE, { recursive: true });
  // ready: skip first run (no folders read) so a drive starts on the Limits page.
  if (seed === "ready" && !restart) writeFileSync(join(data, "settings.json"), JSON.stringify({ folders: [] }));
  if (manifest && !restart) writeFileSync(join(data, "settings.json"), JSON.stringify(fixtureSettings(fixture, manifest)));
  const place = String(flag("place") || "").split(",").map(Number);
  if (!existsSync(join(data, "window.json")) && place.length === 4 && place.every(Number.isFinite)) writeFileSync(join(data, "window.json"), JSON.stringify({ x: place[0], y: place[1], width: place[2], height: place[3], maximized: false, fullScreen: false }));
  const env = { ...process.env, TOOLSTAT_DATA_DIR: data, ...(home ? fixtureEnv(home) : {}) };
  delete env.ELECTRON_RENDERER_URL; delete env.ELECTRON_RUN_AS_NODE; delete env.CLAUDE_CONFIG_DIR;
  const child = spawn(exe, [...args, `--remote-debugging-port=${port}`, ...PAINT_WHEN_COVERED], { env, detached: true, stdio: "ignore" });
  await new Promise((ok, fail) => { child.once("spawn", ok); child.once("error", fail); });
  child.unref();
  // Windows never reuses a PID while a handle to it is open, and this process holds the child's handle.
  const fail = (m) => { if (child.exitCode === null) killTree(child.pid, data, () => child.exitCode !== null || child.signalCode !== null); die(`${m}; the app this launch started was stopped`); };
  const run = { run: RUN, pid: child.pid, pidStart: started(child.pid), port, app: args.length || app === "installed" ? app : exe, exe, data, seed, home, startedAt: new Date().toISOString() };
  if (!run.pidStart) fail(`could not read the start time of pid ${child.pid}, so a later stop could not tell it from another program`);
  writeFileSync(STATE, JSON.stringify(run, null, 2));
  const deadline = Date.now() + 60_000; let last = null;
  while (Date.now() < deadline) {
    if (!ours(run)) fail(`the app exited during start, or pid ${child.pid} no longer matches its start time; see ${join(data, "logs")}`);
    try { last = await withSession((s) => s.ev(LOOK)); if (last.screen === "onboarding" || last.screen === "shell") break; } catch { /* not up yet */ }
    await sleep(300);
  }
  if (!last || !["onboarding", "shell"].includes(last.screen)) fail(`not ready within 60 s (last: ${JSON.stringify(last)})`);
  console.log(JSON.stringify({ ready: true, run: RUN, pid: child.pid, port, app, data, evidence: EVIDENCE, screen: last.screen }, null, 2));
}

async function doctor() {
  const s = state(), out = { run: RUN, pid: s.pid, processUp: ours(s), port: s.port, app: s.app, exe: s.exe, data: s.data };
  // The port must belong to the process this run started, not to another instance or app.
  try {
    out.portOwner = WIN
      ? Number(execFileSync("netstat", ["-ano", "-p", "TCP"], { encoding: "utf8" }).split("\n").find((l) => l.includes(`127.0.0.1:${s.port} `) && l.includes("LISTENING"))?.trim().split(/\s+/).pop())
      : Number(execFileSync("lsof", ["-nP", `-iTCP:${s.port}`, "-sTCP:LISTEN", "-t"], { encoding: "utf8" }).trim().split("\n")[0]);
  } catch { out.portOwner = null; }
  out.portIsOurs = out.portOwner === s.pid;
  // The app logs its own version at start, into the run's data folder.
  try {
    const logs = join(s.data, "logs"), f = readdirSync(logs).filter((n) => n.endsWith(".jsonl") || n.endsWith(".log")).sort().pop();
    const start = readFileSync(join(logs, f), "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((e) => e?.msg === "start" || e?.event === "start" || e?.message === "start");
    out.version = start?.version ?? start?.data?.version ?? null;
  } catch { out.version = null; }
  try { out.look = await withSession((x) => x.ev(LOOK)); } catch (e) { out.look = null; out.pageError = String(e.message); }
  out.ok = out.processUp && out.portIsOurs && !!out.look && out.look.screen !== "unknown";
  console.log(JSON.stringify(out, null, 2));
  if (!out.ok) process.exit(1);
}

async function click(target) {
  // Text matches a visible button, link, tab, radio or label by its words or aria-label; css: takes a selector.
  const find = target.startsWith("css:") ? `document.querySelector(${JSON.stringify(target.slice(4))})`
    : `[...document.querySelectorAll('button,a,[role=button],[role=radio],[role=tab],label,summary')].filter((e) => e.offsetWidth || e.offsetHeight)
        .find((e) => { const t = (e.getAttribute('aria-label') || e.innerText || '').trim().replace(/\\s+/g, ' '); return t === ${JSON.stringify(target)}; })
      ?? [...document.querySelectorAll('button,a,[role=button],[role=radio],[role=tab],label,summary')].filter((e) => e.offsetWidth || e.offsetHeight)
        .find((e) => (e.getAttribute('aria-label') || e.innerText || '').includes(${JSON.stringify(target)}))`;
  await withSession(async (s) => {
    const box = await s.ev(`(() => { const e = ${find}; if (!e) return null; e.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      const r = e.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2, hit = document.elementFromPoint(x, y);
      return { x, y, disabled: !!e.disabled, covered: hit && (hit === e || e.contains(hit)) ? null : hit ? hit.tagName.toLowerCase() + (hit.getAttribute("class") ? "." + hit.getAttribute("class").trim().split(/\\s+/).join(".") : "") : "nothing" }; })()`);
    if (!box) die(`nothing visible matches "${target}"; run look`);
    if (box.disabled) die(`"${target}" is disabled`);
    if (box.covered) die(`"${target}" is covered at its centre (${Math.round(box.x)}, ${Math.round(box.y)}) by ${box.covered}; run look`);
    // Chromium hands mouse input to the page with a frame: in a window Windows is not painting, the first event waits about 5 s.
    if (!(await s.ev(paintsWithin(10_000)))) die(`the page drew no animation frame in 10 s (window minimized, or Windows is not painting it); "${target}" was not clicked`);
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await s.send("Input.dispatchMouseEvent", { type, x: box.x, y: box.y, button: "left", clickCount: 1 });
    await sleep(250);
    console.log(JSON.stringify(await s.ev(LOOK), null, 2));
  });
}

async function key(code) {
  // A focused button acts on Enter or Space only through the character the key types.
  const typed = { Enter: { text: "\r" }, Space: { key: " ", vk: 32, text: " " } }[code] ?? {};
  const mods = (flag("alt") ? 1 : 0) | (flag("ctrl") ? 2 : 0) | (flag("shift") ? 8 : 0);
  const keyName = /^Digit\d$/.test(code) ? code.slice(5) : /^Key[A-Z]$/.test(code) ? code.slice(3).toLowerCase() : code === "Comma" ? "," : code;
  const vk = /^Digit\d$/.test(code) ? 48 + Number(code.slice(5)) : /^Key[A-Z]$/.test(code) ? code.charCodeAt(3) : { Escape: 27, Enter: 13, Tab: 9, F11: 122, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Comma: 188 }[code];
  await withSession(async (s) => {
    const ev = { key: typed.key ?? keyName, code, modifiers: mods, windowsVirtualKeyCode: typed.vk ?? vk };
    await s.send("Input.dispatchKeyEvent", { type: "keyDown", ...ev, ...(typed.text && { text: typed.text, unmodifiedText: typed.text }) });
    await s.send("Input.dispatchKeyEvent", { type: "keyUp", ...ev });
    await sleep(250);
    console.log(JSON.stringify(await s.ev(LOOK), null, 2));
  });
}

async function typeEnv(name) {
  const text = typeof name === "string" ? process.env[name] : undefined;
  if (!text) die(`type --env: environment variable ${name} is not set`);
  await withSession(async (s) => {
    if (!(await s.ev('document.activeElement instanceof HTMLInputElement && document.activeElement.type === "password"'))) die("type --env types only into a focused password field; click the key field first");
    await s.send("Input.insertText", { text }); await sleep(150);
  });
  console.log(JSON.stringify({ typed: text.length }));
}

async function drag(target) {
  // A real mouse drag: press at the centre of a css: selector, move by --dx/--dy in steps, release. --mid saves a shot
  // while the button is still down, to show what the page previews during the drag.
  if (!target?.startsWith("css:")) die("drag takes a css:<selector>");
  const dx = Number(flag("dx") || 0), dy = Number(flag("dy") || 0), steps = Math.max(1, Number(flag("steps") || 12)), mid = flag("mid");
  await withSession(async (s) => {
    const box = await s.ev(`(() => { const e = document.querySelector(${JSON.stringify(target.slice(4))}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    if (!box) die(`nothing matches "${target}"`);
    if (!(await s.ev(paintsWithin(10_000)))) die("the page drew no animation frame in 10 s; nothing was dragged");
    await s.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.y });
    await s.send("Input.dispatchMouseEvent", { type: "mousePressed", x: box.x, y: box.y, button: "left", buttons: 1, clickCount: 1 });
    for (let k = 1; k <= steps; k++) {
      await s.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x + (dx * k) / steps, y: box.y + (dy * k) / steps, button: "left", buttons: 1 });
      await sleep(40);
    }
    await sleep(300);
    if (typeof mid === "string") {
      mkdirSync(EVIDENCE, { recursive: true });
      const file = join(EVIDENCE, `${String(Date.now())}-${mid.replace(/[^\w.-]+/g, "_")}.png`);
      writeFileSync(file, Buffer.from((await s.send("Page.captureScreenshot", { format: "png" })).data, "base64"));
      console.log(file);
    }
    await s.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: box.x + dx, y: box.y + dy, button: "left", buttons: 0, clickCount: 1 });
    await sleep(400);
  });
}

async function shot(name) {
  if (!name) die("shot needs a name");
  mkdirSync(EVIDENCE, { recursive: true });
  const file = join(EVIDENCE, `${String(Date.now())}-${name.replace(/[^\w.-]+/g, "_")}.png`);
  await withSession(async (s) => writeFileSync(file, Buffer.from((await s.send("Page.captureScreenshot", { format: "png" })).data, "base64")));
  console.log(file);
}

async function record(name) {
  if (!name) die("record needs a name");
  const seconds = Number(flag("seconds") || 30), fps = 10;
  if (!(seconds > 0)) die("--seconds must be a positive number");
  mkdirSync(EVIDENCE, { recursive: true });
  const file = join(EVIDENCE, `${name.replace(/[^\w.-]+/g, "_")}.mp4`);
  const ff = spawn("ffmpeg", ["-y", "-loglevel", "error", "-f", "image2pipe", "-framerate", String(fps), "-c:v", "mjpeg", "-i", "-",
    "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", "-c:v", "libx264", "-pix_fmt", "yuv420p", file], { stdio: ["pipe", "ignore", "inherit"] });
  await new Promise((ok, fail) => { ff.once("spawn", ok); ff.once("error", (e) => fail(new Error(e.code === "ENOENT" ? "ffmpeg is not on PATH" : e.message))); });
  ff.stdin.on("error", () => { /* ffmpeg's exit status reports a failed encode */ });
  const exited = new Promise((r) => ff.once("close", r));
  await withSession(async (s) => {
    let frame = null, frameAt = 0;
    s.on((method, p) => { if (method !== "Page.screencastFrame") return; frame = Buffer.from(p.data, "base64"); frameAt = Date.now(); s.send("Page.screencastFrameAck", { sessionId: p.sessionId }).catch(() => {}); });
    await s.send("Page.startScreencast", { format: "jpeg", quality: 80 });
    for (const until = Date.now() + 5000; !frame; await sleep(50)) if (Date.now() > until) die("no screencast frame within 5 s");
    // The page sends a frame only when it repaints; repeating the last one keeps the video in real time while the
    // page can still paint. A minimized window, or a covered one without PAINT_WHEN_COVERED, stops painting.
    for (let i = 0, t0 = Date.now(), checked = 0; i < seconds * fps; i++) {
      if (Date.now() - Math.max(frameAt, checked) > 2000) {
        if (!(await s.ev(paintsWithin(500)))) die(`no new frame for 2 s and no animation frame in 0.5 s (window minimized, or Windows is not painting it); ${file} is incomplete`);
        checked = Date.now();
      }
      ff.stdin.write(frame); await sleep(t0 + ((i + 1) * 1000) / fps - Date.now());
    }
    await s.send("Page.stopScreencast");
  });
  ff.stdin.end();
  const code = await exited;
  if (code !== 0) die(`ffmpeg exited with status ${code}`);
  console.log(JSON.stringify({ file, seconds, fps }));
}

function stop() {
  const s = state();
  refuseUnknown(s);
  // Only the process tree this run started: never by name, so the installed Toolstat keeps running.
  const mine = ours(s);
  if (!mine && alive(s.pid)) die(`pid ${s.pid} is running, but its start time is not the one run "${RUN}" recorded, or could not be read, so it may be another program. Nothing was killed and ${RUN_DIR} is kept. Check that pid, then delete the folder by hand.`);
  if (mine) killTree(s.pid, s.data);
  const keep = flag("keep-data"), pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
  for (let i = 0; i < 20 && mine && ours(s); i++) pause();
  if (mine && ours(s)) die(`pid ${s.pid} is still running`);
  // The GPU and renderer children let go of the profile a few seconds after the kill.
  for (let i = 0; !keep && existsSync(RUN_DIR); i++) {
    try { rmSync(RUN_DIR, { recursive: true, force: true }); } catch (e) { if (i >= 60) die(`could not remove ${RUN_DIR}: ${e.message}`); pause(); }
  }
  console.log(JSON.stringify({ stopped: s.pid, evidence: EVIDENCE, evidenceKept: existsSync(EVIDENCE) }));
}

try {
  if (cmd === "launch") await launch();
  else if (cmd === "doctor") await doctor();
  else if (cmd === "look") console.log(JSON.stringify(await withSession((s) => s.ev(LOOK)), null, 2));
  else if (cmd === "eval") console.log(JSON.stringify(await withSession((s) => s.ev(argv[0])), null, 2));
  else if (cmd === "click") await click(argv[0]);
  else if (cmd === "drag") await drag(argv[0]);
  else if (cmd === "key") await key(argv[0]);
  else if (cmd === "type" && argv.includes("--env")) await typeEnv(flag("env"));
  else if (cmd === "type") await withSession(async (s) => { await s.send("Input.insertText", { text: argv[0] ?? "" }); await sleep(150); console.log(JSON.stringify(await s.ev("document.activeElement?.value ?? null"))); });
  else if (cmd === "shot") await shot(argv[0]);
  else if (cmd === "record") await record(argv[0]);
  else if (cmd === "stop") stop();
  else die("usage: node drive.mjs launch|doctor|look|eval|click|key|type|shot|record|stop [--run NAME] (see the top of this file)");
} catch (e) { die(String(e.message ?? e)); }
