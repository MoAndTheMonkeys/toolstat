# Toolstat verification map

The maintained source for verifying what a Toolstat user sees and does. Read this index before you drive the app, then follow the matching feature file as the recipe. When a change adds or moves a user path, update its file in the same change.

| Feature | File |
|---|---|
| First run: what was found, what is read, Start | [onboarding.md](onboarding.md) |
| Limits page: plan windows, money limits, Check now, Heartbeat | [limits.md](limits.md) |
| Pages and keys: bottom bar, 1 to 9, Settings, focus mode, full screen, last page | [navigation.md](navigation.md) |
| Dashboards: new, rename, delete, add chart, widget options | [dashboards.md](dashboards.md) |
| Settings: six sections, Limits rows, accounts and hub, appearance, folders, diagnostics | [settings.md](settings.md) |

## Baseline

- Every recipe uses `node .claude/skills/verify-toolstat/drive.mjs` from the repo root. It is written `drive` below.
- Start from `drive launch --run <name>` (first run) or `--seed ready` (opens on Limits, reads no history), as the recipe says. `drive doctor` must say `"ok": true` before you drive.
- A recipe that compares numbers starts from `--seed fixture:<dir>` on a fixture from `scripts/measure/gen-history.py`, so trunk and the branch read the same records. `drive record <name>` keeps a video of the drive.
- Drive only a run you launched. An installed Toolstat keeps running and is never stopped.

## Proof

- Capture `look` before and after each action, plus a `shot` of the result.
- For a stored change, read the file in `.verify/runs/<run>/data/` too, or relaunch with `--restart` and look again.
- A path you could not reach is reported with the command you tried and the precondition that failed. A path you skipped is not reported as verified through another one.
- `drive stop` at the end. Screenshots in `.verify/evidence/` hold real usage and stay private.
