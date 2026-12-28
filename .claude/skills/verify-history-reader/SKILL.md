---
name: verify-history-reader
description: Bounded exhaustive check that Toolstat's incremental history reader (src/main/history/scan.ts and the line parsers) always ends in the same history as one fresh read, whatever order tools write and Toolstat reads in; files a tool deleted keep their usage as last read and are set aside for that comparison. Use before merging any change to scan.ts, parse.ts or how HistoryService calls scan(), and when token totals look doubled, missing or attributed to the wrong project after live reads.
---

# Verify the history reader

## The promise

**Property.** However Claude Code and Codex write their history files (whole lines, half lines, rewrites in place, truncation, deletion) and however Toolstat's full reads and live reads fall in between, the next full read leaves the same merged history as reading the same files once from an empty cache: every response once, with the same tokens, model, project and time, and the same count of skipped lines.

**Harm if broken.** Totals, costs and project charts drift from what is on disk (a response counted twice, a rewritten figure kept stale, a model or project lost) and stay wrong, because the cache carries the error from read to read and across restarts.

## Run it

```
pnpm verify:history
```

4 to 6 minutes. It runs `test/formal/history-incremental.check.ts` through `test/formal/vitest.config.mts`, separate from `pnpm test`.

- **Five groups of two or three files,** each checked on its own. Claude Code and Codex: Claude session `claudeA`, whose first line is malformed so a 3-step sequence reaches the skipped count, a forked Claude session `claudeB` that holds a copy of one of A's responses with the same output from `F:\Code\proj-b`, so the tie order picks its folder, and a response made in `F:\Code\proj-c\sub`, and a Codex rollout whose session starts in `F:\Code\proj-c`, so B's response rolls up to `proj-c` once the rollout's first line is read. Claude Code session folders: files under `projects/<encoded start folder>/` as Claude Code keeps them, `claudeMain` in `f--code-proj-e` with a response from `F:\Code\proj-e\sub`, its subagent `claudeSub` in `f--code-proj-e/s9/subagents/`, whose folder must not count as a start folder, and `claudeOwn` in `f--code-proj-e-sub`, which makes `F:\Code\proj-e\sub` a start folder of its own and moves the other two files' `sub` responses out of `proj-e`. Muse: a parent session `museParent` whose workspace arrives on its first line and changes on its third, a subagent `museKid` with no workspace of its own, which takes the parent's, and a subagent `museKid2` with its own. Grok and Kimi: a Grok `updates.jsonl` whose project comes from its folder name, with a non-usage line between two turns, and two Kimi agents of one session, `kimiMain` with a session-sum line that must be skipped and `kimiAgent`, both taking the project from the session's `state.json`. Pi: a session `piMain` whose first line names its folder, with a tool result that carries usage, and `piFork`, forked from it into a shorter folder, holding copies of `piMain`'s first response and tool result, which keep `piMain`'s folder however the files are read.
- **Exhaustive part:** per group, every sequence of up to 3 operations (7,240 sequences from 19 operations; 2,380 from 13 for Pi's two files): for each file append a line, append half a line, rewrite a usage figure in place, truncate the last line, delete, or live-read that file; or a full read.
- **Random part:** per group, 300 seeded sequences of 24 operations, half of them on one file only.
- Each sequence ends with a full read. The check then compares the store's merged history (`HistoryDb.merged()`) and `skippedLines()` with those of a new store that reads the same files once. Deleted files' records must be what the store held when they went.
- After every live and full read, what the read changed (`HistoryDb.change()`) goes through `toWire()`, `structuredClone()` and `fromWire()` into a page map, as `HistoryService` sends it, and that map must equal `merged()`. The change must name exactly the responses added, changed and removed between the two merged histories, and the store's count and each tool's earliest response must match.
- After every full read the merged history must also equal `test/formal/reference.ts`: every file parsed whole and every copy merged in one pass, with none of the store's folding, change tracking or SQL. A story where a live read saw more of a file than any full read did, before the file went, skips this comparison. Then the check saves, goes back to the save (`save()`, `revert()`), and must find the same entries and history.

Raise the bound with `TS_FV_DEPTH=4` (every 4-step sequence, about 137,000 per group, 7 to 8 minutes each), `TS_FV_SAMPLES=3000`, `TS_FV_LEN` or another `TS_FV_SEED`. A failure prints the operations in order and both histories as `[key, output, input, project, model]`. Replay a random failure with the same `TS_FV_SEED`.

## What it runs on

The real code against real files in a temp folder: `scan()`, `readLines()`, `hashPrefix()`, `listFiles()` and `skippedLines()` in `src/main/history/scan.ts`, `HistoryDb` in `src/main/history/db.ts` on an in-memory SQLite database, `parseClaudeLine()`, `preferCopy()`, `parseCodexLine()`, `codexUsage()`, `parseMuseLine()`, `parseGrokLine()`, `parseKimiLine()` and `parsePiLine()` in `src/main/history/parse.ts`, and `toWire()` and `fromWire()` in `src/shared/wire.ts`. A live read is `scan(sources, cache, undefined, { quick: true, paths: [file] })`, the call `HistoryService.rescan(true)` makes in `src/main/history/service.ts`.

No verifier proves properties of TypeScript that reads files, so this checks the real code on every case up to the bound instead of proving it for all cases. It is a model checker done by enumeration, not a proof.

## Bounds and assumptions

- **Assumption:** a write changes the file's size or modified time. `scan()` skips a file whose inode, size and time are unchanged, by design. The check moves a fake clock with `utimes` after each write.
- **Exhaustive up to 3 operations.** Longer stories are sampled, not exhausted. Rerun at `TS_FV_DEPTH=4 TS_FV_SAMPLES=0` after a large change.
- **Not covered:**
  - Two Muse or Codex files that hold one response with different projects. Which copy wins depends on file order; with such copies in the Muse group the random part fails.
  - The cost of `change()`. `test/muse.test.ts` times a read that brings 400 Muse sessions against a whole merge.
  - Two folders that tie for one Claude response inside one file, and a deleted file holding a fuller copy than a current one. `test/history-db.test.ts` holds both.
  - `HistoryService`'s queueing of reads, the watcher, the 2 s live timer and the minute's poll (`test/live.test.ts`).
  - A restart (the in-memory hash map `running` starts empty), the import of `history-cache.json` and a damaged store (`test/history-db.test.ts`).
  - Files renamed or moved between folders.
  - A forked Codex session holding its parent's turns (`rootId` in the `codex-tc:` key). The state rides in `CodexState`, which the check carries across appends, but no fixture holds a fork.
  - Windows 8.3 short names (`longPath()` and its memo in `normalizeProject()`); the temp folder's path is used as given.
  - `listFiles()`'s order against the serial walk it replaced: both reads list files the same way, so this check cannot see the order change. `test/list-files.test.ts` compares the list with a serial walk.
  - OpenCode, Hermes Agent and Antigravity databases (`src/main/history/sqlite.ts`, `src/main/history/antigravity.ts`). `scan()` rereads a database whole whenever the database or its `-wal` file changes size or time, so it carries no state across reads for this check to exercise. OpenCode's and Hermes' one database is also reread on every full read; Antigravity's conversation databases, one per conversation, are not. A database whose last read failed is read again when it changes, and unchanged at most every 10 minutes (`RETRY_FAILED_MS`). `test/history-sqlite.test.ts` covers the reread after a row lands in the log, and `test/history-antigravity.test.ts` a full read that rereads only the conversation that changed, and the retry of a failed one.
  - Lines longer than the 1 MB read chunk. `test/scan-lines.test.ts` reads one 20 MB line.
  - Whether the parsers map tokens correctly at all.
- **Correctness of the mapping itself is a different property.** A parsing mistake made the same way on both reads passes this check. `test/history.test.ts` and `test/oracle-agreement.test.ts` (against `scripts/recount.py`) cover the mapping.

## Coverage record

| Covered code | What the check relies on |
|---|---|
| `scan.ts` `scan()` | skip test, append test (`same`), prefix hash check, quick read trusting `running`, `unchecked`, deletion of unseen files, each file's `skipped` count carried across appends and reset on a reread |
| `scan.ts` `readLines()` | only complete lines consumed; offset at a line boundary |
| `db.ts` `put()`, `retell()`, `pick()`, `resolve()` | a file keeps only the copies that can count; one record per response; Codex turn model and cwd; `codex-tc:` dropped when the file has usage records; a Muse subagent without a workspace takes its parent session's; `normalizeProject()` |
| `scan.ts` `startsOf()`, `claudeFolders()`, `startFolder()` | a Claude or Codex response's project is the nearest start folder above its working folder, from every file in the cache; a Claude file offers only the folder right under `projects/` (a subagent's folder below it is no start folder), or every folder of a path without `projects/` |
| `db.ts` `touch()`, `rollUp()`, `change()` | every response a write can alter is noted as the page has it before the write: a reread, returned, deleted or dropped file's, a Codex turn's whose context line arrives or changes, the fallback counts a usage record ends, a Muse subagent's when its parent's workspace changes, and every response whose project moves when the set of start folders does; a record counts as changed by `sameRecord()` |
| `parse.ts` `parseClaudeLine()`, `preferCopy()` | key from message id and request id; the copy with the larger output wins, and copies that tie take the shorter, then smaller folder, whatever the order files are read in |
| `parse.ts` `parseCodexLine()`, `CodexState` | state carried across appends (`structuredClone(old.codex)`) |
| `parse.ts` `parseMuseLine()`, `MuseState` | workspace carried across appends |
| `parse.ts` `parseGrokLine()`, `parseKimiLine()`; `scan.ts` `sessionProject()` | one record per model of a Grok turn keyed by event id; Kimi `turn` records only; the session project set on a new entry and carried across appends |
| `parse.ts` `parsePiLine()`; `db.ts` `pick()` | the session folder and a fork's start (`forkedAt`) from a Pi file's first line, kept in the entry across appends; a forked session's copies keyed by response id, or by entry id and time, and the original outranking a copy in `preferCopy()` |
| `wire.ts` `toWire()`, `fromWire()` | the page's map applies a change's removals, additions and changes by key, and a whole history replaces it |
| `service.ts` `rescan()` | a live read passes only the files seen growing, with `quick: true` |
| `service.ts` `scanOnce()` | every read, the first included, sends what `change()` returns and nothing when that is empty |

The check describes the code at the commit that last changed this file.

## When you change the covered code

1. See what moved since then: `git diff $(git log -1 --format=%h -- .claude/skills/verify-history-reader/SKILL.md) -- src/main/history src/shared/wire.ts`.
2. Run `pnpm verify:history`.
3. **It fails.** Read the printed operations as a story ("half a line of the Codex rollout, a live read, the rest of the line, a full read") and replay it by hand in a scratch test if needed.
   - A real bug: the incremental history lost, doubled or changed a response a fresh read has. Report it with that story. Do not weaken the check to pass.
   - A modeling error: the check does something the tools never do, or breaks the assumption above. Fix the check and say why in its comments.
   - An intended change of behavior on both paths (a new key, a new merge rule) cannot fail this check by itself, because both sides change. If it fails, the incremental path differs from the fresh one, which is the bug this check exists for.
4. **New covered behavior** (a new tool, a new state carried across appends, a new skip rule): add its file to a group in `GROUPS`, or a new group, or its operation to `opsOf()`. Then show the check failing on a broken copy of that code, for example by removing the new state from the `entry` built in `scan()`.
5. Update the table when a name or rule moved.

## Proof that it can fail

Each of these one-line breaks of the real code made `pnpm verify:history` fail. Each was put back afterwards.

- **Prefix hash ignored** (`same = true` in `scan()`): rewrites before the read offset were kept stale.
- **Full read trusting live appends** (dropping `!(old.unchecked && !opts.quick)` from the skip test): caught by a single-file random run.
- **Half-written line consumed** (`readLines()` reading the remainder at end of file): a live read of half a line lost the response.
- **Codex state lost across appends** (`newCodexState()` in place of `structuredClone(old.codex)`): the session id and project were lost (`codex-tc:?:2110` with project null against `codex-tc:sess-x:2110` with `F:\Code\proj-c`).
- **First Claude copy wins** (`preferCopy()` returning `a`): the fresh read and the incremental read see files in a different order.

Two more breaks failed the exhaustive part alone (`TS_FV_SAMPLES=0`):

- **Skipped lines forgotten on an append** (`entry.skipped =` in place of `+=` in `scan()`): append claudeA, live read, append claudeA, full read gave incremental 0, fresh 1.
- **Skipped lines kept on a reread** (a new entry starting from `old.skipped`): append claudeA, live read, truncate claudeA, full read gave incremental 1, fresh 0.

With the merge in `db.ts`, each of these breaks failed at `TS_FV_DEPTH=2 TS_FV_SAMPLES=60`:

- **Start folders ignored** (`rollUp()` noting no response).
- **A late Codex turn ignored** (`retell()` without its update).
- **Fallback counts kept** (`retell()` without its delete).
- **Subagents not noted** (`set()` without `touchSubagents()`).
- **Old records kept on a reread** (`put()` without its delete).
- **An entry not saved** (`set()` marking only new files unsaved).

Before the store, these failed too and guard code that is still there: `fromWire()` skipping `change.removed`, and `preferCopy()` returning `a` on equal output.

With the Pi group added, three one-line breaks made it fail:

- **Pi folder lost on an append** (`project: undefined` for Pi in the entry `scan()` continues from): append piMain, live piMain, append piMain, full read. Exhaustive part alone.
- **Pi fork copies by file order** (`preferCopy()` used for Claude only): random part only.
- **Pi fork start lost on an append** (`forkedAt: undefined` in the entry `scan()` continues from), after the fork's copies were marked: random part only.

Not caught, as expected: keeping `codex-tc:` fallback records next to usage records changes both reads the same way. That is a mapping error, outside this property.
