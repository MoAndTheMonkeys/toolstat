# Working on Toolstat

Toolstat is a desktop app that shows the limits, cost and tokens of the AI coding tools on the person's own computer. Someone who writes no code installs it, presses Start and sees useful figures.

## Promises that no change may break

- Before Start, nothing is read, run or downloaded, except the beginning of files in a folder the person picks under **Look in another folder**. After it, history is read only from the folders ticked in Settings, Data, and always read-only; a tool that appears later is ticked there by itself. Beside those, only a project's icon and Git name and Grok's settings file are read.
- A tool's sign-in files are never opened, and its settings are never edited.
- No model is called and no chat message is sent. Usage data never leaves the computer.
- A figure that is missing is shown as missing, never as 0: an unpriced model, a window a tool did not report, a day with no history.
- Token kinds never overlap: uncached input + cache read + cache write + output = total. Each tool's own meaning is mapped in `src/main/history/parse.ts`, and `test/samples.ts` holds an invented session for each.
- An update installs only when the person asks and the release key signed it (`src/main/release.ts`).

## Where things are

- `src/main`: history readers, prices, limit checks, updates. `src/shared`: data contracts and dashboard figures, with no Node or browser code. `src/renderer`: the interface.
- One table, `src/shared/tool-table.ts`, describes every tool. A new tool starts there.
- `test/samples.ts` holds one invented session per tool. `test/fakes/` holds stand-in tools and invented hub replies.
- `src/main/former-name.ts` carries over installs from Usageboard, the app's name before 0.6.0. The `guid` in `electron-builder.yml` is part of that too, so do not change it.

## Checks

- `python check.py --fast` before a push, `python check.py` for everything. Red is fixed in the code.
- For a change that can be seen, drive the built app with the `verify-toolstat` skill, on a made-up history.
- For a change to `src/main/history/`, use the `verify-history-reader` skill, and raise `READER_VERSION` when a parsed figure changes.
- Private things never enter the repo: no real history, log, screenshot of real usage, name or path. A cleaned copy of a real session or reply is still real: invent test data from nothing. `scripts/check-public.mjs` looks for them.

## Pull requests and releases

- One pull request is one change. Its first two sentences say what was wrong and what happens now.
- A release: raise `version` in `package.json` and add its section to `CHANGELOG.md`, whose first line is shown beside the Update button. Merge with `gh pr merge --merge` from an account whose GitHub setting "Keep my email addresses private" is on; with it off, GitHub writes the account's real address into the merge. Then push the tag `v<version>`. GitHub builds a draft; `scripts/release/sign.mjs release` signs it; the owner publishes it.
