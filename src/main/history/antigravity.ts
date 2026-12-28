// Antigravity's agy engine keeps one SQLite database per conversation, from its own CLI and from apps that drive it
// (T3 Code over ACP). Each model call agy makes is a planner step whose protobuf metadata holds that call's usage
// (ModelUsageStats) and its finish time; the call's generator row adds the model's name. Only those blobs and the
// workspace are decoded, field by field: no prompt, thought or tool text is kept, and `step_payload` is never selected.
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import type { KeyedRecord } from "./parse";

interface Field { n: number; wire: number; v: number; s: number; e: number }

/**
 * A varint at `p` and the position after it; throws when it runs past `e`. Past 2^53 the value is no longer exact (agy's
 * negative int64s take ten bytes), so a reader that needs the number checks it with `exact`.
 */
function varint(b: Uint8Array, p: number, e: number): [number, number] {
  let v = 0;
  for (let mul = 1; p < e; mul *= 128) {
    const x = b[p++];
    v += (x & 0x7f) * mul;
    if (!(x & 0x80)) return [v, p];
  }
  throw new Error("bad varint");
}

/** A count or time read from a varint; a negative or overflowing one makes the block undecodable. */
function exact(v: number): number {
  if (!Number.isSafeInteger(v)) throw new Error("varint out of range");
  return v;
}

/** A protobuf message's fields in order; throws on a truncated or impossible encoding. */
function* fields(b: Uint8Array, s = 0, e = b.length): Generator<Field> {
  let p = s;
  while (p < e) {
    let tag: number;
    [tag, p] = varint(b, p, e);
    const n = Math.floor(exact(tag) / 8), wire = tag % 8;
    if (n < 1) throw new Error("bad field");
    if (wire === 0) {
      let v: number;
      [v, p] = varint(b, p, e);
      yield { n, wire, v, s: 0, e: 0 };
      continue;
    }
    // Length-delimited, 64-bit and 32-bit fields are skipped by their size; groups never appear in agy's blobs.
    let len = wire === 1 ? 8 : wire === 5 ? 4 : -1;
    if (wire === 2) [len, p] = varint(b, p, e);
    if (len < 0) throw new Error("bad wire type");
    exact(len);
    const start = p;
    p += len;
    if (p > e) throw new Error("truncated");
    yield { n, wire, v: len, s: start, e: p };
  }
}

const first = (b: Uint8Array, s: number, e: number, n: number): Field | undefined => { for (const f of fields(b, s, e)) if (f.n === n) return f; };
const text = (b: Uint8Array, f: Field) => Buffer.from(b.buffer, b.byteOffset + f.s, f.e - f.s).toString("utf8");

/** A google.protobuf.Timestamp, as epoch milliseconds. */
function millis(b: Uint8Array, f: Field): number | null {
  let sec = 0, nanos = 0;
  for (const x of fields(b, f.s, f.e)) { if (x.n === 1 && x.wire === 0) sec = exact(x.v); else if (x.n === 2 && x.wire === 0) nanos = exact(x.v); }
  return sec > 0 ? exact(sec * 1000 + Math.floor(nanos / 1e6)) : null;
}

/** ModelUsageStats: 1 model enum, 2 uncached input, 3 output with thinking, 4 cache write, 5 cache read. Absent is zero. */
function usage(b: Uint8Array, f: Field) {
  const u = { model: 0, input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
  for (const x of fields(b, f.s, f.e)) {
    if (x.wire !== 0) continue;
    if (x.n === 1) u.model = x.v; else if (x.n === 2) u.input = exact(x.v); else if (x.n === 3) u.output = exact(x.v); else if (x.n === 4) u.cacheWrite = exact(x.v); else if (x.n === 5) u.cacheRead = exact(x.v);
  }
  return u;
}

/** A generator row: the step it produced (field 2, the first step index), and its model (1.19, else its enum 1.4.1). */
function generation(b: Uint8Array): { step: number | null; model: string | null; modelEnum: number } {
  let step: number | null = null, model: string | null = null, modelEnum = 0;
  for (const f of fields(b)) {
    if (f.n === 2 && step == null) step = f.wire === 0 ? exact(f.v) : f.wire === 2 && f.e > f.s ? exact(varint(b, f.s, f.e)[0]) : null;
    else if (f.n === 1 && f.wire === 2) {
      for (const x of fields(b, f.s, f.e)) {
        if (x.n === 19 && x.wire === 2) model = text(b, x);
        else if (x.n === 4 && x.wire === 2) modelEnum = usage(b, x).model;
      }
    }
  }
  return { step, model, modelEnum };
}

/** The conversation's first workspace folder (trajectory metadata 1.1, a file URL); null when none or not a local path. */
function workspace(db: DatabaseSync): string | null {
  const row = db.prepare("select data from trajectory_metadata_blob where id = 'main'").get() as { data?: Uint8Array } | undefined;
  if (!(row?.data instanceof Uint8Array)) return null;
  try {
    const ws = first(row.data, 0, row.data.length, 1);
    const uri = ws?.wire === 2 ? first(row.data, ws.s, ws.e, 1) : undefined;
    return uri?.wire === 2 ? fileURLToPath(text(row.data, uri)) : null;
  } catch { return null; }
}

/**
 * One record per model call agy made, keyed by conversation and step so a reread finds the same responses. A call with
 * no tokens (a failed request) is no response; a usage block that cannot be decoded, or has no time, is skipped.
 */
export function readAntigravity(db: DatabaseSync, path: string): { records: KeyedRecord[]; rows: number; skipped: number } {
  // A model number two generators name differently names neither: a call without its own generator row is unknown.
  const models = new Map<number, string>(), byEnum = new Map<number, string | null>();
  for (const r of db.prepare("select data from gen_metadata").iterate() as Iterable<{ data: unknown }>) {
    if (!(r.data instanceof Uint8Array)) continue;
    try {
      const g = generation(r.data);
      if (g.step != null && g.model) models.set(g.step, g.model);
      if (g.model && g.modelEnum) byEnum.set(g.modelEnum, byEnum.has(g.modelEnum) && byEnum.get(g.modelEnum) !== g.model ? null : g.model);
    } catch { /* the step's own usage still counts; its model falls back to the enum's name */ }
  }
  const project = workspace(db), file = basename(path).replace(/\.db$/i, "");
  const records: KeyedRecord[] = [];
  let rows = 0, skipped = 0;
  for (const r of db.prepare("select idx, metadata from steps where metadata is not null").iterate() as Iterable<{ idx: number; metadata: unknown }>) {
    rows++;
    const b = r.metadata;
    if (!(b instanceof Uint8Array)) { skipped++; continue; }
    try {
      let u: ReturnType<typeof usage> | null = null, done: number | null = null, made: number | null = null, cascade: string | null = null;
      for (const f of fields(b)) {
        if (f.wire !== 2) continue;
        if (f.n === 9) u = usage(b, f);
        else if (f.n === 7) done = millis(b, f);
        else if (f.n === 1) made = millis(b, f);
        else if (f.n === 20) { const c = first(b, f.s, f.e, 4); if (c?.wire === 2) cascade = text(b, c); }
      }
      if (!u) continue;
      if (u.input + u.output + u.cacheRead + u.cacheWrite === 0) continue;
      const ts = done ?? made;
      if (ts == null) { skipped++; continue; }
      records.push({
        key: `antigravity:${cascade || file}:${r.idx}`, ts, tool: "antigravity",
        model: models.get(r.idx) ?? byEnum.get(u.model) ?? "unknown", project,
        input: u.input, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite, cacheWrite1h: 0, output: u.output,
      });
    } catch { skipped++; }
  }
  return { records, rows, skipped };
}
