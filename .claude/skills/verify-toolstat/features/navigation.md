# Pages and keys

A slim bottom bar starts with the logo and the app's name, which lead to Limits, then lists Limits, up to 8 dashboards, New, and the buttons for history refresh, focus mode, full screen and Settings. Keys switch pages without the mouse, and the app reopens on the last page.

## Sub-features

- `nav-home` click the logo or the name, `nav.bar .home`: Limits opens.
- `nav-tabs` click a tab in `nav.bar[aria-label="Pages"]`.
- `nav-digits` `1` to `9` outside text fields; `Alt+1` to `9` anywhere, never AltGr.
- `nav-cycle` `Ctrl+Tab`, and `Ctrl+Shift+Tab` backwards, through the pages and Settings.
- `nav-settings` `Ctrl+,` opens Settings.
- `nav-focus` `F` hides the bars; `Esc` leaves.
- `nav-full` `F11` gives full screen with only the panels; `Esc` or `F11` leave.
- `nav-last` the app reopens on the last page (`settings.json` `lastPage`).

## How to get to it (user POV)

- The bottom bar, the keys above, and the toast naming the page when the bars are hidden.

## Driving it with drive.mjs

Preconditions: `drive launch --run nav --seed ready`; `look` shows `"current": "1 Limits"`.

- **Digits.** `drive key --run nav Digit2` gives `"current": "2 Overview"`.
- **Settings.** `drive key --run nav Comma --ctrl` gives `"current": "Settings"`.
- **Cycle.** `drive key --run nav Tab --ctrl` from Settings returns to `1 Limits`.
- **Focus mode.** `drive key --run nav KeyF`, then `drive eval --run nav '!!document.querySelector("nav.bar")?.offsetHeight'`, which is `false` while the bar is hidden. `drive key --run nav Escape` brings it back.
- **Last page.** Go to a page, `drive stop --run nav --keep-data`, `drive launch --run nav --restart`, then `look`. The same page is current.
- **Proof.** `look` after each key, and `lastPage` in `settings.json`.

## Gotchas

- `F11` changes the real window. Leave full screen before you stop, or the next `--restart` opens full screen.
- Keys are sent to the page, so a focused text field swallows digits: `Escape` leaves the field first.
