# Contributing

Bug reports and small fixes are welcome. For a new feature, open an issue first, so nobody builds something that does not fit.

**Never attach your real history, logs or screenshots of your own usage.** They hold project names and account figures. Use the made-up history below.

A contribution comes under the project's own licence, the [GNU Affero General Public License, version 3 only](LICENSE).

## Set up

You need Node 24, pnpm and Python 3.11 or later.

```
pnpm install
pnpm dev
```

## Check a change

`python check.py --fast` runs the quick checks and `python check.py` runs all of them. GitHub runs the same command on every pull request.

To see the app with made-up data:

```
python scripts/measure/gen-history.py .verify/fixture --scale 0.02
pnpm build
node .claude/skills/verify-toolstat/drive.mjs launch --app source --seed fixture:.verify/fixture
```

That run uses the made-up folder as its home: it reads no history of yours, runs none of your tools and asks for no limit. Settings, Data still shows where your copy of the code sits, so leave that page out of a picture.

A change to `src/main/history/` also needs `pnpm verify:history`. A pull request says what was wrong and what happens now, with a picture before and after when the change can be seen.
