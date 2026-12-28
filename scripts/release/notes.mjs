#!/usr/bin/env node
// Prints one version's section of CHANGELOG.md, the text of its release. The first line shows beside the Update button.
//   node scripts/release/notes.mjs 0.6.0
import { readFileSync } from "node:fs";

const version = process.argv[2], sections = readFileSync(new URL("../../CHANGELOG.md", import.meta.url), "utf8").split(/^## /m).slice(1);
const notes = sections.find((s) => s.split(/\r?\n/, 1)[0].trim() === version)?.replace(/^.*\r?\n/, "").trim();
if (!notes) { console.error(`notes: CHANGELOG.md has no section for ${version}`); process.exit(1); }
console.log(notes);
