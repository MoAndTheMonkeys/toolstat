"""Independent recount of local token history, written separately from the TypeScript reader.
Usage: python3 -I scripts/recount.py [since_iso [until_iso]]  -> JSON totals per tool and model."""
import json, glob, os, sys, datetime
since = datetime.datetime.fromisoformat(sys.argv[1]).timestamp() if len(sys.argv) > 1 else 0
until = datetime.datetime.fromisoformat(sys.argv[2]).timestamp() if len(sys.argv) > 2 else 1e12
home = os.path.expanduser('~')
def ts(s): return datetime.datetime.fromisoformat(s.replace('Z', '+00:00')).timestamp()
tot = {}
def add(tool, model, i, cr, cw, o):
    for k in (tool, tool + '|' + model):
        t = tot.setdefault(k, [0, 0, 0, 0, 0])
        t[0] += 1; t[1] += i; t[2] += cr; t[3] += cw; t[4] += o
# Claude: unique (message id, request id), largest output wins.
best = {}
for f in glob.glob(home + '/.claude/projects/**/*.jsonl', recursive=True):
    for line in open(f, errors='replace'):
        try: d = json.loads(line)
        except Exception: continue
        if d.get('type') != 'assistant': continue
        m = d.get('message') or {}; u = m.get('usage')
        if not u or m.get('model') == '<synthetic>': continue
        k = (m.get('id'), d.get('requestId'))
        if k not in best or u['output_tokens'] > best[k][1]['output_tokens']: best[k] = (d, u)
for d, u in best.values():
    if not since <= ts(d['timestamp']) < until: continue
    add('claude', d['message'].get('model') or 'unknown', u['input_tokens'], u.get('cache_read_input_tokens') or 0, u.get('cache_creation_input_tokens') or 0, u['output_tokens'])
# Codex: token_usage_record by response_id; model from the turn_context of the same turn.
for f in glob.glob(home + '/.codex/sessions/**/rollout-*.jsonl', recursive=True) + glob.glob(home + '/.codex/archived_sessions/**/rollout-*.jsonl', recursive=True):
    turns = {}; seen = set()
    rows = []
    for line in open(f, errors='replace'):
        try: rows.append(json.loads(line))
        except Exception: continue
    for d in rows:  # every turn_context in the file, wherever it appears
        if d.get('type') == 'turn_context': turns[(d.get('payload') or {}).get('turn_id')] = (d.get('payload') or {}).get('model')
    for d in rows:
        p = d.get('payload') or {}
        if d.get('type') == 'token_usage_record' and p.get('response_id') not in seen:
            seen.add(p.get('response_id'))
            if not since <= ts(d['timestamp']) < until: continue
            u = p['usage']; cached = u.get('cached_input_tokens') or 0; w = u.get('cache_write_input_tokens') or 0
            add('codex', turns.get(p.get('turn_id')) or 'unknown', u['input_tokens'] - cached - w, cached, w, u['output_tokens'])
print(json.dumps(tot, indent=1, sort_keys=True))
