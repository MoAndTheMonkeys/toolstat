# First run

One screen. Until Start no tool is run, no file is opened and nothing is downloaded: the app only checks which commands and folders exist. The screen opens with the logo and the app's name, names what it found, says what Start reads and which tools it asks, and has one Start button. Start saves the choice and opens Limits.

## Sub-features

- `ob-found` the tools found by command or by history folder.
- `ob-choose` "Choose what to read" (collapsed): a checkbox per found tool with its folders, Project icons, and "Look in another folder". An unticked tool's folders are not read and its limits are not asked (`hiddenLimits` gets `<tool>/*`).
- `ob-none` nothing found: an install link per tool, "Look in another folder", "Check again" and "Open Toolstat anyway".

## Driving it with drive.mjs

- **Start.** `drive launch --run ob`, `drive look --run ob` shows `"screen": "onboarding"`, then `drive click --run ob Start`. `settings.json` holds `folders` and `"lastPage": "limits"`.
- **Choose.** `drive click --run ob "css:.obchoose summary"`, then click a tool's checkbox.
- **Stand-in tools.** Launch with `TOOLSTAT_MADE_UP_HOME` set to an empty folder, which the app then uses as its home without looking at this computer's tools, folders or variables, and put wrappers around `test/fakes/` in its `bin` folder: each answers `--version` itself and sets `FAKE_MODE` for the state wanted. `TOOLSTAT_PICK_FOLDER` stands in for the folder dialog; a made-up run takes only a folder inside its made-up home.

## Gotchas

- Without a made-up home the folders are the person's real history: Start reads them, read-only.
- A Sign in click opens a real terminal window on the screen.
