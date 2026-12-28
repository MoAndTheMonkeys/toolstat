#!/usr/bin/env python3
"""Write a synthetic Claude Code, Codex and Muse Code history into a fresh fixture directory for measurement.

Deterministic for a given --scale, --days and --now (seeded). The 1.0 shape is a chosen round set of
synthetic parameters for a heavy single-user history: 600 Claude Code session files with 50,000
usage lines in about 2 GB, and 120 Codex rollouts with 8,000 usage lines in about 250 MB. --muse adds
Muse session.jsonl records as that share of all records (default 0: none, so older fixtures keep their
bytes); a third of them carry no cache fields. Filler lines stand in for prompts and tool output, which
the parser reads and skips. No real content is used.

The destination must not exist, or must be a fixture this script made (it holds .toolstat-fixture.json);
an owned fixture is replaced whole. Any other directory is refused, so a real home is never touched.
The manifest records the parameters, the fixture's "now", the exact usage-line counts and the history
folders, relative to DEST, that the drivers seed into settings.json (scripts/measure/fixture.mjs).

usage: gen-history.py DEST [--scale 1.0] [--days 90] [--muse 0] [--now <ISO 8601 UTC; default the current hour>]
"""
import argparse, json as _json, os, random, shutil, sys, uuid
from datetime import datetime, timedelta, timezone

MANIFEST = ".toolstat-fixture.json"
ap = argparse.ArgumentParser()
ap.add_argument("dest")
ap.add_argument("--scale", type=float, default=1.0)
ap.add_argument("--days", type=int, default=90)
ap.add_argument("--muse", type=float, default=0.0, help="Muse records as a share of all records, from 0 to below 1")
ap.add_argument("--now", help="fixture time, ISO 8601 UTC; default: the current hour")
a = ap.parse_args()
if not 0 <= a.muse < 1:
    sys.exit("--muse must be at least 0 and below 1")

dest = os.path.abspath(a.dest)
if os.path.exists(dest):
    if not os.path.isfile(os.path.join(dest, MANIFEST)):
        sys.exit(f"refusing to write into {dest}: not a fixture made by this script")
    shutil.rmtree(dest)
os.makedirs(dest)

now = datetime.fromisoformat(a.now.replace("Z", "+00:00")) if a.now else datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
rnd = random.Random(f"{a.scale}:{a.days}")


class json:  # compact, like the tools write; the parsers' quick filters match compact JSON
    @staticmethod
    def dumps(o): return _json.dumps(o, separators=(",", ":"))


SHAPE = {"claude_files": 600, "claude_usage": 50000, "claude_bytes": 2.0e9, "codex_files": 120, "codex_usage": 8000, "codex_bytes": 2.5e8}
S = {k: max(1, int(v * a.scale)) for k, v in SHAPE.items()}
S["muse_usage"] = round((S["claude_usage"] + S["codex_usage"]) * a.muse / (1 - a.muse))
S["muse_files"] = max(1, S["muse_usage"] // 80) if S["muse_usage"] else 0
FOLDERS = {"claude": ".claude/projects", "codex": ".codex/sessions", "muse": ".local/share/muse/sessions"}
PROJECTS = [f"/home/synth/Projects/project-{i:02d}" for i in range(40)] + [f"/home/synth/work/client-{i}/app" for i in range(12)]
CLAUDE_MODELS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-1", "claude-opus-4-7"]
CODEX_MODELS = ["gpt-5.5", "gpt-5.4", "gpt-5.3-codex", "gpt-6-sol"]
MUSE_MODELS = ["muse-wonder-full-1.0", "muse-spark-1.3"]
FILL = "x" * 4096


def when(i, n):
    # Older days are sparser, like a history that grew over time; the newest file ends before `now`.
    f = (i / max(1, n - 1)) ** 0.7
    return now - timedelta(days=a.days * (1 - f)) - timedelta(hours=8, minutes=rnd.randint(0, 600))


def filler(target):
    size = rnd.randint(200, min(60000, max(201, target)))
    return json.dumps({"type": "user", "message": {"role": "user", "content": FILL[: size % 4096] + FILL * (size // 4096)}}) + "\n"


def write_claude():
    files, usage, fill = S["claude_files"], S["claude_usage"], S["claude_bytes"] // S["claude_files"]
    k = 0
    for fi in range(files):
        proj = rnd.choice(PROJECTS)
        d = os.path.join(dest, FOLDERS["claude"], proj.replace("/", "-"))
        os.makedirs(d, exist_ok=True)
        n = usage // files + (1 if fi < usage % files else 0)
        start, model, written = when(fi, files), rnd.choice(CLAUDE_MODELS), 0
        with open(os.path.join(d, f"{uuid.UUID(int=rnd.getrandbits(128))}.jsonl"), "w", newline="\n") as f:
            for j in range(n):
                while written < fill * (j + 1) / max(1, n):
                    line = filler(fill // max(1, n)); f.write(line); written += len(line)
                ts = (start + timedelta(seconds=j * 20)).isoformat().replace("+00:00", "Z")
                rec = {"type": "assistant", "timestamp": ts, "cwd": proj, "requestId": f"req_{k}", "uuid": str(uuid.UUID(int=rnd.getrandbits(128))),
                       "message": {"id": f"msg_{k}", "model": model, "usage": {"input_tokens": rnd.randint(1, 4000), "output_tokens": rnd.randint(10, 3000),
                       "cache_read_input_tokens": rnd.randint(0, 120000), "cache_creation_input_tokens": rnd.randint(0, 8000)}}}
                line = json.dumps(rec) + "\n"; f.write(line); written += len(line); k += 1
    return k


def write_codex():
    files, usage, fill = S["codex_files"], S["codex_usage"], S["codex_bytes"] // S["codex_files"]
    k = 0
    for fi in range(files):
        start = when(fi, files)
        d = os.path.join(dest, FOLDERS["codex"], start.strftime("%Y/%m/%d"))
        os.makedirs(d, exist_ok=True)
        sid, proj, written = str(uuid.UUID(int=rnd.getrandbits(128))), rnd.choice(PROJECTS), 0
        n = usage // files + (1 if fi < usage % files else 0)
        with open(os.path.join(d, f"rollout-{start.strftime('%Y-%m-%dT%H-%M-%S')}-{sid}.jsonl"), "w", newline="\n") as f:
            f.write(json.dumps({"type": "session_meta", "timestamp": start.isoformat(), "payload": {"id": sid, "cwd": proj}}) + "\n")
            for j in range(n):
                tid, ts = f"turn_{k}", (start + timedelta(seconds=j * 30)).isoformat().replace("+00:00", "Z")
                f.write(json.dumps({"type": "turn_context", "timestamp": ts, "payload": {"turn_id": tid, "model": rnd.choice(CODEX_MODELS), "cwd": proj}}) + "\n")
                while written < fill * (j + 1) / max(1, n):
                    line = json.dumps({"type": "response_item", "timestamp": ts, "payload": {"type": "message", "content": FILL * rnd.randint(1, 8)}}) + "\n"
                    f.write(line); written += len(line)
                inp = rnd.randint(1000, 90000)
                f.write(json.dumps({"type": "token_usage_record", "timestamp": ts, "payload": {"turn_id": tid, "response_id": f"resp_{k}",
                        "usage": {"input_tokens": inp, "cached_input_tokens": rnd.randint(0, inp), "output_tokens": rnd.randint(10, 4000)}}}) + "\n")
                k += 1
    return k


def write_muse():
    # Muse's input_tokens include the cached part; the parser splits it out (src/main/history/parse.ts).
    files, usage = S["muse_files"], S["muse_usage"]
    os.makedirs(os.path.join(dest, FOLDERS["muse"]), exist_ok=True)
    k = 0
    for fi in range(files):
        start, sid = when(fi, files), str(uuid.UUID(int=rnd.getrandbits(128)))
        d = os.path.join(dest, FOLDERS["muse"], start.strftime("%Y/%m/%d"), sid)
        os.makedirs(d)
        n = usage // files + (1 if fi < usage % files else 0)
        ev = lambda seq, us, kind, payload: {"schema_version": 1, "id": f"ev_{sid}_{seq}", "stream": {"kind": "session", "id": sid}, "sequence": seq,
                                             "recorded_at": int(us), "record_type": "event", "payload_type": kind, "payload": payload}
        t0 = start.timestamp() * 1e6
        with open(os.path.join(d, "session.jsonl"), "w", newline="\n") as f:
            f.write(json.dumps(ev(0, t0, "runtime.session.metadata", {"kind": "metadata", "record": {"workspace_root": rnd.choice(PROJECTS), "model_id": rnd.choice(MUSE_MODELS)}})) + "\n")
            for j in range(n):
                us = t0 + (j + 1) * 25e6
                f.write(json.dumps(ev(2 * j + 1, us, "runtime.session", {"kind": "run", "run_id": f"run_{j}", "event": {"kind": "tool_output", "text": FILL * rnd.randint(1, 5)}})) + "\n")
                inp = rnd.randint(1000, 90000)
                u = {"input_tokens": inp, "output_tokens": rnd.randint(10, 4000)}
                if k % 3:
                    cr = rnd.randint(0, inp)
                    u |= {"cached_tokens": cr, "cache_read_tokens": cr, "cache_write_tokens": rnd.randint(0, inp - cr) if k % 5 == 0 else 0, "reasoning_tokens": rnd.randint(0, 64)}
                f.write(json.dumps(ev(2 * j + 2, us, "runtime.session", {"kind": "run", "run_id": f"run_{j}", "event": {"kind": "model_completed", "usage": u, "duration_ms": rnd.randint(100, 9000),
                        "finish_reason": "stop", "model": rnd.choice(MUSE_MODELS)}})) + "\n")
                k += 1
    return k


c, x, m = write_claude(), write_codex(), write_muse()
# Flush the fixture's own files and directories before returning (fsync each; not a host-wide sync):
# launching the app while gigabytes of just-written fixture data were still being written back was
# measured to slow first starts by several seconds.
t_sync = datetime.now(timezone.utc)
# Windows flushes only files opened for writing and cannot open a directory.
WIN = os.name == "nt"
for r, ds, fs in os.walk(dest, topdown=False):
    for name in fs:
        fd = os.open(os.path.join(r, name), os.O_RDWR if WIN else os.O_RDONLY); os.fsync(fd); os.close(fd)
    if not WIN:
        fd = os.open(r, os.O_RDONLY); os.fsync(fd); os.close(fd)
sync_s = (datetime.now(timezone.utc) - t_sync).total_seconds()
size = sum(os.path.getsize(os.path.join(r, f)) for r, _, fs in os.walk(dest) for f in fs)
files = sum(len([f for f in fs if f.endswith(".jsonl")]) for _, _, fs in os.walk(dest))
manifest = {"generator": "toolstat gen-history 3", "scale": a.scale, "days": a.days, "muse": a.muse, "fixtureNow": now.isoformat().replace("+00:00", "Z"),
            "shape": S, "folders": FOLDERS, "claudeUsage": c, "codexUsage": x, "museUsage": m, "expectedRecords": c + x + m,
            "files": files, "bytes": size, "fsyncSeconds": round(sync_s, 1)}
with open(os.path.join(dest, MANIFEST), "w") as f:
    _json.dump(manifest, f, indent=1)
print(_json.dumps(manifest))
