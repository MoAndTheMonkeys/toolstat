# Dashboards

Named dashboards built from chart widgets on a 12-column grid. A person creates, renames and deletes dashboards, adds charts from the 14 in "Add a chart", and moves, resizes or removes widgets. Changes are saved about 400 ms after the last edit. The board never scrolls.

## Sub-features

- `dash-new` New tab, name dialog, new empty dashboard.
- `dash-rename` and `dash-delete` from Dashboard actions (Rename…, Delete…, with a confirmation).
- `dash-add` "Add a chart" dialog: a click on an entry adds it.
- `dash-migrate` a saved widget of a chart that was cut opens as its replacement (`REPLACED` in `src/shared/dashboards.ts`): write one of each `kind` into the stopped run's `dashboards.json`, then `launch --restart`.
- `dash-widget` Widget options menu: width, height, Remove with Undo.
- `dash-duel` Head to head: Share (Daily or 7-day average) in Widget options on day ranges only, saved as `avg` in `dashboards.json`; a hatched band before the history start of a tool with a tenth of the range's tokens.
- `dash-noscroll` at any window size the board scales instead of scrolling.

## How to get to it (user POV)

- The `New` tab in the bottom bar; the Dashboard actions menu on a dashboard page; Widget options on each widget.

## Driving it with drive.mjs

Preconditions: `drive launch --run dash --seed ready`, then `drive key --run dash Digit2` (Overview).

- **New dashboard.** `drive click --run dash New`, `drive click --run dash "css:.dlg input"`, `drive type --run dash "Verify board"`, then `drive key --run dash Enter`. The new dashboard opens, no dialog stays open, focus is on `New`, and `dashboards.json` in the data folder lists it.
- **Add a chart.** `drive click --run dash "Add chart"` opens the "Add a chart" dialog. A `click` on an entry's name adds that chart at once. The widget appears and `dashboards.json` gains an element.
- **Remove and Undo.** `drive click --run dash "Widget options"`, then `Remove`. The toast offers `Undo`; clicking it brings the widget back.
- **Head to head.** In the Add a chart dialog the entry's words are `Head to head On this dashboard Who holds what share, and did a new model change it?` once one is on the board. Range: click `css:.react-grid-item:nth-child(<n>) select[aria-label="Range of Head to head"]`, then `key ArrowDown` and `key Enter`. Share is the third `label.mrow` in the open menu. A tooltip shows during `drag 'css:.react-grid-item:nth-child(<n>) .plot svg' --dx <px> --mid <name>`; click `css:.elabout` first, or text the last drag selected swallows the press.
- **No scroll.** `drive eval --run dash 'document.scrollingElement.scrollHeight <= innerHeight'` is `true`.
- **Proof.** A `shot` after each change and `dashboards.json` read after the 400 ms save.

## Gotchas

- the New and Rename name fields save when Enter is released, so the key never reaches the button focus returns to.

- `type` inserts at the caret and keeps what the field holds, so in Rename `type " x"` adds to the current name. It prints the field's value; `null` means the click missed the field.
- The Overview from a fresh profile is not on disk until its first edit (see onboarding.md).
- Shots show real projects and models; keep them private.
