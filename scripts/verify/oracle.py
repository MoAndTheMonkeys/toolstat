#!/usr/bin/env python3
"""Expected dashboard figures for a synthetic history, worked out independently of the app.

usage: oracle.py HOME --now 2026-10-20T01:00:00+09:00 [--range 7d,30d] [--tool claude] [--model M]... [--project PATH]... [--limit 6]

Run it on the machine under test (the local timezone decides day starts) with an explicit --now, so
previous-period figures can be reproduced; read the app at the same minute. It reads what the app
reads: HOME/.claude/projects/**/*.jsonl, HOME/.config/claude/projects/**/*.jsonl,
HOME/.codex/{sessions,archived_sessions}/**/rollout-*.jsonl and HOME/.local/share/muse/sessions/**/session.jsonl
(CLAUDE_CONFIG_DIR, CODEX_HOME and XDG_DATA_HOME are not supported), and HOME/.config/Toolstat/prices.json.

Supported input domain. Anything outside it stops with exit status 2 before any figure is printed,
because the app's result would not be predictable from these rules:
- Every line that mentions usage parses as JSON (no line still being written), every timestamp is an
  ISO time with an offset, and every token count present is a finite number >= 0, with the required
  input and output counts present (the app would skip or blank such a line silently).
- Claude: assistant lines with message.usage input_tokens and output_tokens; optional cache read,
  cache creation and cache_creation.ephemeral_1h_input_tokens. Model "<synthetic>" is skipped, as
  in the app. Repeated copies of one response (same message id and request id) are counted once,
  keeping the copy with the largest output; copies that tie on output but differ otherwise are refused.
- Codex: token_usage_record lines with input_tokens and output_tokens; cached_input_tokens optional
  (without it the input split is unknown: total still counts, cost leaves the record unpriced).
  Refused: cache_write_input_tokens, token_count fallback events, and one response_id appearing
  with different figures in two places (the app keeps whichever copy it read first).
- Muse: runtime.session model_completed events with usage input_tokens and output_tokens, a numeric
  recorded_at in microseconds and an event id; input_tokens include the cached and cache-write parts.
  Without cache_read_tokens or cached_tokens the cache read is not reported and the input split is
  unknown, so cost leaves the record unpriced; a reported cache write is still kept.
  Refused: subagent session files and one event id appearing with different figures.
- Projects are the recorded folder path (full path, so client-5/app and client-6/app stay distinct);
  no folder is "Unattributed". Git worktree grouping is out of scope: fixture paths must not exist.

Rules mirrored from the app: src/main/history/parse.ts, db.ts and scan.ts (HistoryDb.pick, normalizeProject),
src/shared/query.ts (period), src/shared/dashdata.ts (intervalFor, select, totals, rank, series) and
src/shared/pricing.ts (priceLookup, costOf). 24h runs from the start of the hour 23 hours before --now,
7d, 30d and 90d from local midnight N-1 days before, today, week and month from local midnight, the
Monday and the 1st; every range ends at --now inclusive. The previous period is the same length
immediately before. Buckets are hours up to a week and days beyond. Totals follow dashdata: cost sums
the priced responses and `unpriced` counts the others. A series keeps the --limit largest keys and folds
the rest into Other. As in dashdata, a cost cell keeps its priced sum and counts its unpriced responses,
a cell with nothing priced is null (never $0), and a key with nothing priced ranks after every priced one.
"""
import argparse, bisect, json, math, os, re, sys
from datetime import datetime, timedelta, timezone

ap = argparse.ArgumentParser()
ap.add_argument("home")
ap.add_argument("--now", required=True, help="ISO time with offset, e.g. 2026-10-20T01:00:00+09:00")
ap.add_argument("--range", default="7d,30d")
ap.add_argument("--tool", action="append", default=[])
ap.add_argument("--model", action="append", default=[])
ap.add_argument("--project", action="append", default=[], help="full path, or Unattributed")
ap.add_argument("--limit", type=int, default=6, help="series kept before the rest is folded into Other")
ap.add_argument("--json", action="store_true", help="machine-readable output (used by test/oracle-agreement.test.ts)")
a = ap.parse_args()
UN, OTHER = "__none", "__other"
NAME = {UN: "Unattributed", OTHER: "Other"}
a.project = [UN if p == "Unattributed" else p for p in a.project]
RANGES = ("24h", "7d", "30d", "90d", "today", "week", "month")
HOUR_MS = 3600_000
EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)


def refuse(msg):
    print(f"oracle: outside the supported input domain: {msg}", file=sys.stderr); sys.exit(2)


def msof(t): return (t - EPOCH) // timedelta(milliseconds=1)


for rng in a.range.split(","):
    if rng not in RANGES: refuse(f"--range {rng} is not one of {', '.join(RANGES)}")
now = datetime.fromisoformat(a.now)
if now.tzinfo is None: refuse("--now needs a UTC offset")
now_ms = msof(now)
prices = json.load(open(os.path.join(a.home, ".config/Toolstat/prices.json")))["models"]


def price(model):
    for c in (model, re.sub(r"-\d{8}$", "", model), re.sub(r"-\d{4}-\d{2}-\d{2}$", "", model)):
        if prices.get(c): return prices[c]
    return None


def files(root, kind):
    for r, _, fs in os.walk(root):
        for f in sorted(fs):
            if kind == "muse" and f == "session.jsonl" or kind == "claude" and f.endswith(".jsonl") or kind == "codex" and f.startswith("rollout-") and f.endswith(".jsonl"):
                yield os.path.join(r, f)


def ms(s):
    try: t = datetime.fromisoformat(s.replace("Z", "+00:00"))
    except (AttributeError, TypeError, ValueError): refuse(f"timestamp {s!r} is not an ISO time")
    if t.tzinfo is None: refuse(f"timestamp {s!r} has no UTC offset")
    return msof(t)


def tok(u, k, where, required=True):
    """A token count: a finite number >= 0. The app skips a line missing a required count and treats an
    invalid optional one as not reported; either changes figures silently, so both are outside the domain."""
    v = u.get(k) if isinstance(u, dict) else None
    if v is None:
        if required: refuse(f"{k} missing in {where}")
        return None
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or v < 0: refuse(f"{k}={v!r} in {where}")
    return v


def norm(p):
    if not p: return UN
    if re.match(r"[A-Za-z]:[\\/]", p): return re.sub(r"^(.{3,}?)\\+\Z", r"\1", p[0].upper() + p[1:].replace("/", "\\"))
    return re.sub(r"(.)/+\Z", r"\1", p) if len(p) > 1 else p


def same_path(p):
    q = p[4:] if p.startswith("\\\\?\\") else p
    return q.lower() if re.match(r"[A-Za-z]:", q) else p


def root_or_home(p):
    ps = [x for x in re.split(r"[\\/]+", same_path(p)) if x]
    rest = ps[1:] if ps and re.fullmatch(r"[A-Za-z]:", ps[0]) else ps
    return not rest or rest == ["root"] or (len(rest) == 2 and rest[0].lower() in ("home", "users"))


CLAUDE_DIRS, CODEX_STARTS = set(), {}  # every folder name Claude files sessions under; Codex session folders


def start_folder(cwd):
    """The nearest folder, from where the response was made upward, that a session started in (scan.ts startFolder)."""
    if not cwd: return cwd
    p = cwd
    while True:
        if root_or_home(p): return cwd
        if same_path(norm(p)) in CODEX_STARTS: return CODEX_STARTS[same_path(norm(p))]
        if re.sub(r"[^A-Za-z0-9]", "-", p[4:] if p.startswith("\\\\?\\") else p).lower() in CLAUDE_DIRS: return p
        up = p[:max(0, p.rfind("/"), p.rfind("\\"))]
        if up == p: return cwd
        p = up


recs = {}  # key -> record dict


def put(key, r, claude):
    old = recs.get(key)
    if old is None: recs[key] = r; return
    if claude:
        if r["output"] > old["output"]: recs[key] = r
        elif r["output"] == old["output"] and r != old: refuse(f"Claude copies of {key} tie on output but differ")
    elif r != old: refuse(f"{key} appears twice with different figures")


def load_claude(path, lines):
    CLAUDE_DIRS.update(s.lower() for s in re.split(r"[\\/]+", os.path.dirname(path)))
    for ln in lines:
        if '"type":"assistant"' not in ln or '"usage"' not in ln: continue
        try: d = json.loads(ln)
        except ValueError: refuse(f"unparsable usage line in {path}")
        m = d["message"]; u = m["usage"]
        if m.get("model") == "<synthetic>": continue
        cw = tok(u, "cache_creation_input_tokens", path, False)
        r = dict(t=ms(d.get("timestamp")), tool="claude", model=m.get("model") or "unknown", project=norm(d.get("cwd")),
                 input=tok(u, "input_tokens", path), output=tok(u, "output_tokens", path), cacheRead=tok(u, "cache_read_input_tokens", path, False), cacheWrite=cw,
                 cw1h=min(cw or 0, tok(u.get("cache_creation") or {}, "ephemeral_1h_input_tokens", path, False) or 0), unsplit=False)
        put(f"claude:{m.get('id') or '?'}:{d.get('requestId') or d.get('uuid') or d['timestamp']}", r, True)


def load_codex(path, lines):
    turns, pending, last_model, last_cwd, sess_cwd, sess_id = {}, [], None, None, None, None
    for ln in lines:
        if '"token_count"' in ln: refuse(f"token_count fallback events in {path}")
        if not any(k in ln for k in ('"token_usage_record"', '"turn_context"', '"session_meta"')): continue
        try: d = json.loads(ln)
        except ValueError: refuse(f"unparsable usage line in {path}")
        p = d.get("payload") or {}
        if d["type"] == "session_meta": sess_cwd = p.get("cwd") or sess_cwd; sess_id = p.get("id") or sess_id
        elif d["type"] == "turn_context":
            if p.get("turn_id"): turns[p["turn_id"]] = (p.get("model"), p.get("cwd"))
            last_model = p.get("model") or last_model; last_cwd = p.get("cwd") or last_cwd
        elif d["type"] == "token_usage_record":
            u = p["usage"]
            if "cache_write_input_tokens" in u: refuse(f"cache_write_input_tokens in {path}")
            inp, outp = tok(u, "input_tokens", path), tok(u, "output_tokens", path)
            cached = tok(u, "cached_input_tokens", path, False); cached = None if cached is None else min(inp, cached)
            key = f"codex:{p.get('response_id') or (p.get('session_id') or sess_id, d['timestamp'])}"
            pending.append((key, p.get("turn_id"), dict(t=ms(d.get("timestamp")), tool="codex", model=last_model, project=last_cwd or sess_cwd,
                            input=inp - (cached or 0), output=outp, cacheRead=cached, cacheWrite=None, cw1h=0, unsplit=cached is None)))
            if turns.get(p.get("turn_id")):  # the turn as known at this line
                tm, tc = turns[p["turn_id"]]; pending[-1][2]["model"] = tm or last_model; pending[-1][2]["project"] = tc or last_cwd or sess_cwd
    if sess_cwd:
        k = same_path(norm(sess_cwd))
        if k not in CODEX_STARTS or norm(sess_cwd) < CODEX_STARTS[k]: CODEX_STARTS[k] = norm(sess_cwd)
    for key, tid, r in pending:  # a record can precede its turn context; the whole file's turn wins (HistoryDb.retell)
        if tid in turns and (turns[tid][0] or turns[tid][1]):
            r["model"] = turns[tid][0] or r["model"]; r["project"] = turns[tid][1] or r["project"]
        r["model"] = r["model"] or "unknown"; r["project"] = norm(r["project"])
        put(key, r, False)


def load_muse(path, lines):
    if "subagent" in path.replace("\\", "/").split("/"): refuse(f"Muse subagent file {path}")
    workspace = model = None
    for ln in lines:
        if '"runtime.session.metadata"' not in ln and '"model_completed"' not in ln: continue
        try: d = json.loads(ln)
        except ValueError: refuse(f"unparsable usage line in {path}")
        p = d.get("payload") or {}
        if d.get("payload_type") == "runtime.session.metadata":
            rec = p.get("record") or {}
            workspace = rec.get("workspace_root") or workspace; model = rec.get("model_id") or model
            continue
        e = p.get("event") or {}
        if d.get("payload_type") != "runtime.session" or e.get("kind") != "model_completed": continue
        u = e.get("usage")
        inp, outp, at = tok(u, "input_tokens", path), tok(u, "output_tokens", path), tok(d, "recorded_at", path)
        if not d.get("id"): refuse(f"Muse event without id in {path}")
        read = tok(u, "cache_read_tokens", path, False)
        if read is None: read = tok(u, "cached_tokens", path, False)
        cr = None if read is None else min(inp, read)
        write = tok(u, "cache_write_tokens", path, False)
        if write is None and cr is not None: write = 0
        cw = None if write is None else min(inp - (cr or 0), write)
        put(f"muse:{d['id']}", dict(t=int(at // 1000), tool="muse", model=e.get("model") or model or "unknown", project=norm(workspace),
                                    input=inp - (cr or 0) - (cw or 0), output=outp, cacheRead=cr, cacheWrite=cw, cw1h=0, unsplit=cr is None), False)


roots = [(os.path.join(a.home, d), "claude") for d in (".claude/projects", ".config/claude/projects")] + \
        [(os.path.join(a.home, d), "codex") for d in (".codex/sessions", ".codex/archived_sessions")] + \
        [(os.path.join(a.home, ".local/share/muse/sessions"), "muse")]
for root, kind in roots:
    try:
        for path in files(root, kind): {"claude": load_claude, "codex": load_codex, "muse": load_muse}[kind](path, open(path, encoding="utf-8").read().splitlines())
    except (AttributeError, KeyError, TypeError) as e: refuse(f"unexpected record shape under {root}: {e!r}")

for r in recs.values():
    if r["tool"] in ("claude", "codex") and r["project"] != UN: r["project"] = norm(start_folder(r["project"]))
for r in recs.values():
    if r["project"] != UN and os.path.exists(r["project"]): refuse(f"project path exists on this machine (worktree grouping not modelled): {r['project']}")
ordered = sorted(recs.values(), key=lambda r: r["t"])


def total(r): return r["input"] + (r["cacheRead"] or 0) + (r["cacheWrite"] or 0) + r["output"]


def cost(r):
    p = price(r["model"])
    if not p or r["unsplit"]: return None
    parts = [(r["input"], p.get("input")), (r["output"], p.get("output")), (r["cacheRead"] or 0, p.get("cacheRead"))]
    short, hour = (r["cacheWrite"] or 0) - r["cw1h"], r["cw1h"]
    parts += [(short, p.get("cacheWrite")), (hour, p.get("cacheWrite1h"))]
    if any(q and pr is None for q, pr in parts): return None
    return sum(q * pr for q, pr in parts if q)


def passes(r):
    return (not a.tool or r["tool"] in a.tool) and (not a.model or r["model"] in a.model) and (not a.project or r["project"] in a.project)


def local_midnight(day): return round(datetime(day.year, day.month, day.day).timestamp() * 1000)


def period(rng):
    here = datetime.fromtimestamp(now_ms / 1000).date()
    if rng == "24h":
        loc = datetime.fromtimestamp(now_ms / 1000)
        start = now_ms - (loc.minute * 60_000 + loc.second * 1000 + now_ms % 1000) - 23 * HOUR_MS
    elif rng == "today": start = local_midnight(here)
    elif rng == "week": start = local_midnight(here - timedelta(days=here.weekday()))
    elif rng == "month": start = local_midnight(here.replace(day=1))
    else: start = local_midnight(here - timedelta(days=int(rng[:-1]) - 1))
    end, starts = now_ms + 1, []
    if rng in ("24h", "7d", "today", "week"): starts = list(range(start, end, HOUR_MS))
    else:
        day = datetime.fromtimestamp(start / 1000).date()
        while local_midnight(day) < end: starts.append(local_midnight(day)); day += timedelta(days=1)
    return start, end, starts


def new_cell(): return dict(sum=0, priced=0, unpriced=0)


def add(cell, v):
    if v is None: cell["unpriced"] += 1
    else: cell["sum"] += v; cell["priced"] += 1


def value_of(cell): return cell["sum"] if cell["priced"] else None if cell["unpriced"] else 0


def series(sel, starts, key, measure):
    value = cost if measure == "cost" else (lambda r: r["output"]) if measure == "output" else total
    by = {}
    for r in sel: add(by.setdefault(r[key], new_cell()), value(r))
    order = lambda c: -1 if value_of(c) is None else value_of(c)
    ranked = sorted(by.items(), key=lambda kv: (-order(kv[1]), kv[0]))
    keys = [k for k, _ in ranked[:a.limit]] + ([OTHER] if len(ranked) > a.limit else [])
    idx = {k: i for i, k in enumerate(keys)}
    cells = [[new_cell() for _ in starts] for _ in keys]
    for r in sel: add(cells[idx.get(r[key], idx.get(OTHER))][bisect.bisect_right(starts, r["t"]) - 1], value(r))
    return dict(keys=keys, vals=[[value_of(c) for c in row] for row in cells], unpriced=[[c["unpriced"] for c in row] for row in cells])


def totals(sel):
    cs = [cost(r) for r in sel]
    return dict(tokens=sum(map(total, sel)), output=sum(r["output"] for r in sel), cacheRead=sum(r["cacheRead"] or 0 for r in sel),
                cost=sum(c for c in cs if c is not None), unpriced=sum(c is None for c in cs), responses=len(sel))


out = []
say = (lambda *x: None) if a.json else print
iso = lambda t: datetime.fromtimestamp(t / 1000).astimezone().isoformat(timespec="minutes")
for rng in a.range.split(","):
    start, end, starts = period(rng)
    prev_start = start - (end - start)
    cur = [r for r in ordered if passes(r) and start <= r["t"] < end]
    prev = [r for r in ordered if passes(r) and prev_start <= r["t"] < start]
    w = dict(label=rng, start=start, end=end, buckets=starts, totals=totals(cur), previous=totals(prev),
             series={g: {m: series(cur, starts, g, m) for m in ("total", "output", "cost")} for g in ("model", "tool", "project")})
    out.append(w)
    for label, t, lo in ((rng, w["totals"], start), (f"{rng} previous", w["previous"], prev_start)):
        say(f"{label} [{iso(lo)} to {iso(lo + end - start)}]: total {t['tokens']:,} output {t['output']:,} cache read {t['cacheRead']:,} "
            f"responses {t['responses']} cost ${t['cost']:.5f} unpriced responses {t['unpriced']}")
    for g in ("model", "tool", "project"):
        for m in ("total", "output", "cost"):
            s = w["series"][g][m]
            say(f"  {m} by {g} ({len(starts)} buckets): " + ", ".join(
                f"{NAME.get(k, k)} {sum(x for x in v if x is not None):,.5f} + {sum(n)} unpriced" if m == "cost" else f"{NAME.get(k, k)} {sum(v):,}"
                for k, v, n in zip(s["keys"], s["vals"], s["unpriced"])))
if a.json: print(json.dumps(dict(records=len(recs), windows=out)))
say(f"records {len(recs)}, now {now.isoformat(timespec='seconds')}, filters tool={a.tool} model={a.model} project={a.project}, limit {a.limit}")
