# Limits

The first page. One card holds a line per plan window the installed tools report: tool, short window name (`5 h`, `Weekly`, `Fable`), remaining bar, percent left and a countdown to the reset, plus the money limits Claude Code reports (Spend limit, Usage credits). The exact reset time and the reading's age are in the countdown's hover; a source with no reading says why in one sentence, with its buttons beside it (Sign in, Copy update command, Retry, Hide). A tool that is not installed has no line; "Add a tool" links its install page. Each tool's first line ends in a ↻ button ("Check <Tool> now"). The Live dashboard's Limits widget draws the same lines without the buttons. Below sits Heartbeat, which marks a model live when it replied in the last 5 minutes.

## Sub-features

- `lim-claude` Session (5 hours), Weekly all models, Weekly per model, Spend limit, Usage credits, read through the Claude CLI's `get_usage`.
- `lim-codex` the windows from the Codex app-server. On Pro 100, 200, 500 and Business Premium the weekly one reads `Weekly incl. Skydive`, and the hover of its name says why; a widget keeps only the hover.
- `lim-muse` Muse's windows, or the sentence saying its service has no reading.
- `lim-accounts` several accounts of Claude Code, Codex, Grok or Kimi Code: every ticked history folder whose tool folder holds a sign-in file (`signIn` in `src/shared/tool-table.ts`) is read with that tool's home variable set to it. The tool's plain source is the folder its own command uses, so `codex` is the one CODEX_HOME names; `claude` is always the default folder. A folder another app keeps, such as Orca's Codex homes, has a line only while it has something to show. Two accounts tag their lines (Main, Second); one account in two folders shows once, hiding it hides both, and Settings, Accounts says "Same account as Main". The stand-in reads `<folder>/fake-account.json` (`{"email": "two@example.com", "used": 40}`) to act as another account.
- `lim-check` Check now, sharing a 60 s minimum gap with the automatic checks.
- `lim-heart` Heartbeat from history files.
- `lim-schedule` when a tool is checked (`dueAt` in `src/main/limits/poller.ts`): the chosen interval while the window has focus or one of the tool's limits is at 80%, 15 minutes after use here, else hourly; nothing local while the screen is locked. A run whose window is never focused shows the hourly times.

## How to get to it (user POV)

- The app opens on Limits; the `1 Limits` tab; key `1`; `Alt+1` from a text field.

## Driving it with drive.mjs

Preconditions: `drive launch --run lim --seed ready`, and `drive doctor --run lim` says `"ok": true`. Claude Code and Codex are installed and signed in on this computer.

- **Read the lines.** Wait about 10 s, then run `drive eval --run lim '[...document.querySelectorAll(".lgrid .lrow")].map(r => r.innerText.replace(/\s+/g," ") + " | " + (r.querySelector(".lreset, .ltag")?.title ?? ""))'`. Each Claude Code and Codex window shows its percentage and countdown, and its hover reads "Resets … · Read from <Tool> at …, just now".
- **Check now.** Wait 60 s after launch, then run `drive click --run lim "Check Codex now"`. `look` shows no toast, and within about 5 s `logs/toolstat.log` in the run's data folder gains a `limit-check` line with `"tool":"codex"`.
- **Cooldown.** Click again at once. `look` shows the toast `Checked Ns ago. Available again in Ns.` and the log gains no line.
- **Proof.** `drive shot --run lim limits`, and the last `limit-check` lines of the log (tool, state, ms and the tool's version).

## Gotchas

- Readings are live account figures: keep shots private.
- A click within 60 s of the last check is refused on purpose. Count it as a pass for the cooldown, not a failure of the button.
- Card order is Claude Code, Codex, Muse Code, Grok, Kimi Code, Antigravity; `nth-child` follows it.
- A row turned off in Settings (`hiddenLimits`) is still read but not drawn; a tool or account turned off as a whole is neither asked nor drawn. Check `settings.json` before calling a missing row a bug.
- Spend limit draws its bar as remaining money: `$250.00 of $250.00 used` shows 0% with an empty bar.
