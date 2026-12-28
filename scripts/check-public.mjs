#!/usr/bin/env node
// Checks that nothing private is about to be published. Part of `python check.py`.
//
//   node scripts/check-public.mjs                             the files git tracks, as they are on disk
//   node scripts/check-public.mjs --commits origin/main..HEAD   each commit in the range: its files and message, and
//                                                             its author where the private list below is present
//
// It looks for paths into a person's own folders, private network names, e-mail addresses, keys, wording meant for the
// people who make the app, and files that show real usage: recordings, databases, and pictures outside docs/images.
// Words listed in internal/public-denylist.txt (one a line, never committed: it holds real
// names; "cs:" before a word minds its case, "re:" makes it a pattern) are found too;
// without that file, as on GitHub, only the patterns are checked.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), ".."), DENYLIST = join(ROOT, "internal", "public-denylist.txt");
/** Made-up people in tests and examples. */
const NOBODY = "(?:u|me|user|synth|runner|x|alice(?: smith)?|public|shared|<[^>]*>)(?![\\w.-])";
// A bracket around one letter keeps a pattern from matching its own source here.
const PATTERNS = [
  ["a Windows user folder", new RegExp(`\\b[a-z]:[\\\\/]+[u]sers[\\\\/]+(?!${NOBODY}|[<{%$\\\\[])[\\w.-]+`, "i")],
  ["a Mac or Linux home folder", new RegExp(`(?<![\\w.:*])/(?:[U]sers|[h]ome)/(?!${NOBODY}|[<{$\\\\[(])[\\w.-]+`, "i")],
  ["a private network name", /\b(?!example\.)[\w-]+\.[t]s\.net\b/],
  ["an e-mail address", /\b[\w.%+-]+@(?!example\.|(?:users\.noreply\.)?github\.com|anthropic\.com\b|y\.z\b)(?:[a-z0-9-]+\.)+[a-z]{2,}\b/i],
  ["a key", /-----[B]EGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_[A-Za-z0-9]{30,}|sk-[\w-]{20,}|AKIA[0-9A-Z]{16})\b/],
  ["text kept as a list of numbers", /\[\s*\d+(?:\s*,\s*\d+){16,}\s*\]/],
  ["a real tool-call id", /\b[t]oolu_[A-Za-z0-9]{12,}/],
  ["a real hub account id", /\bhub:[a-z]+:[0-9a-f]{16}\b/],
  ["a cleaned copy of real data", /"(?:redacted-\d+|text-\d+)"|[\\/]scrubbed[\\/]/],
  ["an instruction with a date", /\((?:[A-Z][a-z]+, )\d{1,2} [A-Z][a-z]+ 20\d\d\)/],
];
const NEVER = [
  ["a recording", /\.(mp4|mov|mkv|webm|avi|wav|mp3|m4a)$/i],
  ["a database or a session file", /\.(db|sqlite|jsonl)$/i],
  ["a key file", /(^|\/)\.env|\.(pem|key|p12|pfx)$/i],
  ["a picture outside docs/images", /^(?!docs\/images\/|build\/icon\.png$).*\.(png|jpe?g|gif|webp|bmp|heic)$/i],
];
const git = (...args) => execFileSync("git", ["-C", ROOT, ...args], { maxBuffer: 1 << 28 });
const names = (out) => out.toString("utf8").split("\0").filter(Boolean);
const words = existsSync(DENYLIST) ? readFileSync(DENYLIST, "utf8").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#")) : [];
const whole = (w, flags) => new RegExp(`(?<![A-Za-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9])`, flags);
const denied = words.map((w) => ["a word on the private list", w.startsWith("re:") ? new RegExp(w.slice(3), "i") : w.startsWith("cs:") ? whole(w.slice(3), "") : whole(w, "i")]);

const hits = [], seen = new Set();
/** A line as it reads once an escaped or percent-encoded path is written plainly. */
const plain = (line) => line.replace(/%(?:3A|5C|2F)/gi, (c) => decodeURIComponent(c)).replace(/\\{2,}/g, "\\");
const checkText = (where, text, patterns = PATTERNS) => text.split("\n").forEach((line, i) => {
  const read = plain(line);
  for (const [what, re] of [...patterns, ...denied]) if (re.test(line) || re.test(read)) hits.push(`${where}:${i + 1}: ${what}: ${line.trim().slice(0, 160)}`);
});
function checkFile(where, name, data) {
  for (const [what, re] of NEVER) if (re.test(name)) hits.push(`${where}: ${what}`);
  checkText(`${where} (name)`, name);
  if (name === "pnpm-lock.yaml") return; // written by pnpm, with package authors' notices
  // Other projects' licences are kept word for word, with their authors' addresses.
  const patterns = /^build\/licences\/[\w.-]+\.txt$/.test(name) ? PATTERNS.filter(([what]) => what !== "an e-mail address") : PATTERNS;
  if (!data.subarray(0, 8192).includes(0)) checkText(where, data.toString("utf8"), patterns);
}

const range = process.argv[2] === "--commits" ? process.argv[3] || undefined : null;
if (range === undefined) { console.error("--commits needs a range, such as origin/main..HEAD"); process.exit(2); }
// On GitHub, without the private list, a contributor's own name and address in a commit are theirs to give.
const message = (text) => (words.length ? text : text.replace(/^(?:signed-off|co-authored)-by:.*$/gim, ""));
if (range) {
  for (const sha of git("rev-list", "--reverse", range).toString().split("\n").filter(Boolean)) {
    const at = sha.slice(0, 9);
    checkText(`commit ${at}`, message(git("show", "-s", `--format=${words.length ? "%an <%ae>%n%cn <%ce>%n" : ""}%B`, sha).toString()));
    for (const entry of names(git("ls-tree", "-r", "-z", sha))) {
      const [meta, name] = entry.split("\t");
      if (seen.has(entry)) continue;
      seen.add(entry);
      checkFile(`${at}:${name}`, name, git("cat-file", "blob", meta.split(" ")[2]));
    }
  }
} else for (const name of names(git("ls-files", "-z"))) if (existsSync(join(ROOT, name))) checkFile(name, name, readFileSync(join(ROOT, name)));
for (const h of hits) console.log(h);
console.log(`check-public: ${hits.length} found${words.length ? ` (with ${words.length} private words)` : " (no private word list here, patterns only)"}`);
process.exitCode = hits.length ? 1 : 0;
