---
name: verify-toolstat
description: Drive the real Toolstat desktop app (Electron; Windows, Mac or Linux) the way a user does and capture proof. Launches a private instance beside the installed app, clicks and types through real input events, screenshots, and checks the files it writes. Use to prove a change to Limits, dashboards, Settings, first run or keys works in the running app, before calling it done.
---

# Verify Toolstat

Toolstat is an Electron app. `drive.mjs` (next to this file) starts it with its own data folder and a DevTools port, then drives it with real mouse and key events through that port. Run every command from the repo root.

```
node .claude/skills/verify-toolstat/drive.mjs <command> --run <name> ...
```

## On a Mac or Linux

The same commands run there from a clone of the repo; screenshots come from the page itself, so no screen-capture permission is needed.

- `--app installed` opens `/Applications/Toolstat.app` on a Mac and `/opt/Toolstat/toolstat` (the .deb) on Linux. `--app source` uses the repo's Electron.
- Run over ssh with the desktop session's variables, or the window has nowhere to open. Linux (GNOME on Wayland): `XDG_RUNTIME_DIR=/run/user/1000 WAYLAND_DISPLAY=wayland-0 XDG_SESSION_TYPE=wayland DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus`. Without `XDG_SESSION_TYPE=wayland`, Electron tries X11 and exits ("Missing X server"). Mac: an ssh shell can open windows in the signed-in session as is.
- The process is told apart by its start time from `ps`, the port owner comes from `lsof`, and `stop` ends the run's own process group.
- A launch drops `CLAUDE_CONFIG_DIR` and `ELECTRON_RUN_AS_NODE` from the app's environment, as a desktop launch would have neither.

Pick a short `--run` name per task (default `default`). Each run has its own process, port and data folder, so several runs and an installed app can be up at once. Give a second simultaneous run its own `--port`.

## Launch

- Installed app, as users get it: `node .claude/skills/verify-toolstat/drive.mjs launch --run r1`
- Your working tree: run `pnpm build` first, then `... launch --run r1 --app source`. If it says the Electron binary is missing, run `node node_modules/electron/install.js` once.
- A built installer's unpacked exe: `--app <path to Toolstat.exe>`.

`--seed fresh` (default) starts with an empty data folder, so first run (onboarding) opens. `--seed ready` writes `settings.json` with no folders, so the app opens on Limits. Nothing in history is read with `ready`. To read real history, go through onboarding.

`--seed fixture:<dir>` takes a synthetic history made by `scripts/measure/gen-history.py` and uses that folder as the run's home, with first run done, so the app opens on Limits. It looks at no history, variable, sign-in or tool of this computer (`madeUpHome` in `src/main/tools.ts`), so Limits says no tool was found; a stand-in tool goes in `<dir>/bin`. An installed app older than 0.6.1 does not know this and would ask the person's own tools: use `--app source` there. Trunk and a branch seeded from one fixture read the same records, so use it whenever a drive compares numbers. A folder without the fixture's `.toolstat-fixture.json` is refused.

`--place x,y,w,h` sets where a run's window opens; a restart keeps the window where it was.

Launch waits up to 60 s and prints `"ready": true` with `screen` `onboarding` or `shell`. Ready means the page is showing, not merely that the process answers. Limit readings arrive a few seconds later.

The data folder is set with `TOOLSTAT_DATA_DIR`, a test hook in `src/main/tools.ts`; a made-up home without it keeps its data in `<dir>/toolstat-data`. It also moves the single-instance lock, which is why the run can sit beside the installed app.

Launch adds three Chromium switches (`PAINT_WHEN_COVERED` in `scripts/measure/cdp.mjs`). Without them, a run window covered by other windows turns its page `hidden`: frames stop, and the first `click` waits about 5 s. With them, a covered window keeps painting. A minimized window still stops. A `--run` name holds only letters, digits, `.`, `-` and `_`, and not only dots, because launch and stop delete the run's folder.

## Doctor

`... doctor --run r1` is read-only. It needs `"ok": true`: the process is up, the DevTools port belongs to that exact process (`portIsOurs`), the version comes from the run's own log, and the screen is known. Run it first whenever anything looks off. If `portIsOurs` is false, another program holds the port. Stop the run and relaunch with another `--port`.

## Drive

- `look`: the screen (`onboarding`, `shell`), the current page, headings, buttons and alerts or toasts.
- `click "<words>"` clicks the visible button, tab, radio or label whose words or aria-label match exactly; otherwise the first that contains them. `click "css:<selector>"` takes a selector. It is a real mouse press at the element's centre and prints `look` afterwards.
- `drag "css:<selector>" --dx <px> --dy <px> [--steps 12] [--mid <name>]` presses at the element's centre, moves in steps and releases: a widget's corner is `.react-grid-item:nth-child(<n>) .react-resizable-handle`. `--mid` saves a shot while the button is still down, which shows the grid's preview.
- `key <Code> [--alt|--ctrl|--shift]` sends real key events: `Digit1` to `Digit9` (pages), `Comma --ctrl` (Settings), `KeyF` (focus mode), `F11`, `Escape`, `ArrowRight`, `ArrowDown` (next option in a focused select), `Enter`, `Tab --ctrl`.
- `type "<text>"` types into the focused field (click it first) and prints the field's value.
- `type --env <NAME>` types the value of that environment variable into the focused password field and prints only its length. It refuses any other field. Use it for the hub key, never plain `type`, which prints the field back. Never read a key field with `eval`, and take no shot while a key field holds a typed key.
- `eval "<js>"` reads the page and returns JSON. Use it for reading only, never to set state: a proof goes through clicks and keys.

Stable handles: `nav.bar[aria-label="Pages"]` tabs (`1 Limits`, `2 Overview`, `New`), `.lgrid > section` (one group of Limits lines per tool, in the order Claude Code, Codex, Muse Code, Grok, Kimi Code), `.lgrid .lrow` (one line per window), `.lcheck` (the ↻ button, aria-label `Check <Tool> now`), `.obsteps` (onboarding steps), aria-labels such as `Settings`, `Focus mode`, `Full screen`, `Chart bank`, `Widget options`, `Show <Tool> <row>` (Limits row switches in Settings). The recipes per feature are in `features/README.md`; read it before driving, and keep it current when a user path changes.

`click` scrolls the element to the middle of the view first. It exits 1 without clicking when another element covers that centre point, and names that element. It also exits 1 when the page draws no animation frame in 10 s (a minimized window, or one Windows is not painting), because Chromium would hold the press for about 5 s. `key Enter` and `key Space` also type their character, so a focused button acts on them as on a real keypress, and `key Space` types a space into a focused field.

## Evidence

- `shot <name>` writes a PNG to `.verify/evidence/<run>/`, which is gitignored. Screenshots show real usage and account figures, so keep them private and never commit them, on any branch.
- `record <name> --seconds <n>` (default 30) writes `.verify/evidence/<run>/<name>.mp4`, the page at 10 frames per second through `ffmpeg`, which must be on PATH. Drive the app from a second shell while it records, and check the length with `ffprobe`. The page sends a frame only when it repaints, so a still page repeats its last frame. After 2 s without a new frame, `record` asks the page for one animation frame; if none comes within 0.5 s (a minimized window), it exits 1 and the MP4 is incomplete.
- Capture the action and the result: `look` output before and after, plus a shot of the result.
- Check side effects in the run's data folder (`.verify/runs/<run>/data/`): `settings.json` (folders, lastPage, hiddenLimits), `dashboards.json`, `limits.json`, `logs/toolstat.log` (a `limit-check` line per check: tool, state, ms, tool version).
- Except in a `fixture:` run, the real Claude Code, Codex and Muse answer the limit checks. A check sends no chat message and calls no model, but it is a real call to the account. Claude and Codex accept one check per tool per 60 s; a click sooner shows the toast "Checked Ns ago" and is not a failure.
- The `TOOLSTAT_CLAUDE_PATH` and `TOOLSTAT_CODEX_PATH` stand-ins exist, and the window says so when one is used. Use them only for a failure state you cannot reach for real, and label the result simulated.
- This proves the app on this computer, not on a clean one. For a clean Linux, run `scripts/verify/clean-linux.sh <deb>`, which needs Docker.

## Cleanup

`... stop --run r1` kills only the process tree that run started (by PID and its start time, never by name), waits for its children to release the profile, and deletes `.verify/runs/r1/`. Evidence in `.verify/evidence/r1/` stays. For a restart check, `stop --run r1 --keep-data` and then `launch --run r1 --restart` reopen the same app on the same data folder, and a made-up run on its made-up home. A restart that would turn a run on made-up data into one that reads this computer, or the other way round, is refused. Run a plain `stop` at the end.

When the run's PID is running but its start time differs from the one launch saved, or cannot be read, `stop` refuses: it exits 1, kills nothing, keeps `.verify/runs/r1/` and says why. Windows reuses PIDs, so that process may be another program. `node .claude/skills/verify-toolstat/check-stop.mjs` checks this refusal.

Stop every run you launched, including after a failure. Never stop or restart the person's installed Toolstat.
