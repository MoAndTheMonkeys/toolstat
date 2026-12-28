#!/usr/bin/env node
// Prints the text of a release: which file to take, after that version's section of CHANGELOG.md, whose first line shows beside the Update button.
//   node scripts/release/notes.mjs 0.6.0
import { readFileSync } from "node:fs";

const version = process.argv[2], sections = readFileSync(new URL("../../CHANGELOG.md", import.meta.url), "utf8").split(/^## /m).slice(1);
const notes = sections.find((s) => s.split(/\r?\n/, 1)[0].trim() === version)?.replace(/^.*\r?\n/, "").trim();
if (!notes) { console.error(`notes: CHANGELOG.md has no section for ${version}`); process.exit(1); }
const file = (name) => `[${name}](https://github.com/MoAndTheMonkeys/toolstat/releases/download/v${version}/${name})`;
console.log(`${notes}

## Which file do I need?

| Your computer | Download |
|---|---|
| Windows | ${file(`Toolstat-Setup-${version}-x64.exe`)} |
| Mac | ${file(`Toolstat-${version}-universal.dmg`)} |
| Debian or Ubuntu | ${file(`toolstat_${version}_amd64.deb`)} |
| Other Linux | ${file(`Toolstat-${version}-x86_64.AppImage`)} |

You don't need the other files. Windows and Mac show a warning the first time: [what to click](https://github.com/MoAndTheMonkeys/toolstat/blob/main/docs/DETAILS.md#install).

Already have Toolstat? Press **Update** in the app instead.`);
