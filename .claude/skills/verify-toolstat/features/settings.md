# Settings

Six sections, one shown at a time, picked from the list `nav[aria-label="Settings sections"] li button`; choosing one moves focus into it, so the next Tab reaches its first control: Limits (opens first), Accounts, Appearance, Data, Window and keys, Privacy and logs. The others stay in the page as `section[hidden]` (`#set-limits`, `#set-accounts`, `#set-look`, `#set-data`, `#set-window`, `#set-privacy`). Each change is saved to `settings.json` at once.

## Sub-features

- `set-limits` (Limits) check Interval, and the Limits rows grouped by tool: one switch per account, its windows as checkboxes under it.
- `set-accounts` (Accounts) each tool's sign-ins with their last answer, and the hub form behind "I use a CLIProxyAPI hub".
- `set-look` (Appearance) Theme, Background, Spacing, Motion, Project icons, colours.
- `set-folders` and `set-tools` (Data) the folders that are read, where each tool was found, and prices.
- `set-diag` (Privacy and logs) Open logs folder and Copy diagnostics.

## How to get to it (user POV)

- The `Settings` button at the right of the bottom bar, or `Ctrl+,`.

## Driving it with drive.mjs

Preconditions: `drive launch --run set --seed ready`; wait about 10 s for the first limit readings; `drive key --run set Comma --ctrl`; `look` shows `"current": "Settings"`, the six section buttons and the `LIMITS` heading. `drive click --run set "<section>"` opens another section.

- **Hide a Limits row.** Each window keeps its own control named `Show <Tool> [<account> · ]<window>`: `drive click --run set "css:input[aria-label='Show Claude Code Spend limit']"`. `settings.json` `hiddenLimits` holds the row's key. `drive key --run set Digit1`: the Claude Code card no longer shows Spend limit. Click it again to undo. An account with two or more windows also has one switch for all of them, `Show <Tool> <account>` (`Show Kimi Code This computer`, `Show Claude Code Hub · <name>`). Turning an account off, by its switch or by unticking its last window, writes `<source>/*`: the account's line leaves the Limits page and widgets, and stays out when it reports a new window; while only some windows are off the switch is mixed (`indeterminate`, label class `mixed`).
- **Hub accounts without a real hub.** Serve the replies in `test/fakes/hub/` from a local server on `http://127.0.0.1:<port>` that answers `GET /v8/management/credentials` and `POST /v8/management/requests/api-call` by `auth_index`, and connect it in Accounts, "I use a CLIProxyAPI hub", with a made-up key typed through `type --env`. A hub on this computer may use http.
- **Theme.** `drive click --run set "Appearance"`, then click Light in the `Theme` group. `drive eval --run set 'document.documentElement.dataset.theme'` is `light`, and `settings.json` `theme` is `light`.
- **Offline.** Launch with `NODE_USE_ENV_PROXY=1 HTTPS_PROXY=http://127.0.0.1:9 HTTP_PROXY=http://127.0.0.1:9 NO_PROXY=127.0.0.1,localhost` set for the `drive launch` command only. The app's price and hub reads then fail, while `drive` still reaches its DevTools port and the computer's network stays as it is.
- **Proof.** A shot of Settings and of the page it changes, plus `settings.json`.

## Gotchas

- Every line of the Limits page has a switch from the start; its windows appear as checkboxes after the first reading, so wait for that before clicking one.
- Open logs folder opens Explorer on the screen: it is a real window. Close it afterwards.
- Copy diagnostics writes to the real clipboard, shared with the person's session.
