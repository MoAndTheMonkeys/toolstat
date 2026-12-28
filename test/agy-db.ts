// A synthesized agy conversation database for tests: agy's tables, WAL mode, and protobuf blobs written field by field.
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

export const varint = (v: number): number[] => { const out: number[] = []; while (v >= 128) { out.push((v % 128) | 128); v = Math.floor(v / 128); } out.push(v); return out; };
export const num = (n: number, v: number) => [...varint(n * 8), ...varint(v)];
export const bytes = (n: number, b: number[] | string) => { const body = typeof b === "string" ? [...Buffer.from(b)] : b; return [...varint(n * 8 + 2), ...varint(body.length), ...body]; };
export const blob = (...parts: number[][]) => new Uint8Array(parts.flat());
export const time = (sec: number, nanos = 0) => [...num(1, sec), ...num(2, nanos)];
/** ModelUsageStats: 1 model enum, 2 input, 3 output, 4 cache write, 5 cache read, 9 thinking, 10 visible, 11 response id. */
export const stats = (u: { model?: number; input?: number; output?: number; write?: number; read?: number; id?: string }) => [
  ...num(1, u.model ?? 1318), ...(u.input ? num(2, u.input) : []), ...(u.output ? num(3, u.output) : []), ...(u.write ? num(4, u.write) : []), ...(u.read ? num(5, u.read) : []),
  ...(u.output ? [...num(9, Math.floor(u.output / 2)), ...num(10, u.output - Math.floor(u.output / 2))] : []), ...(u.id ? bytes(11, u.id) : []),
];
export const CASCADE = "0f0e0d0c-0000-4000-8000-000000000001";
/** An absolute folder on the system the test runs on, as agy records its workspace. */
export const PROJ = join(tmpdir(), "proj");
export const agyStep = (o: { usage?: number[]; made?: number; done?: number; cascade?: string }) => blob(
  o.made ? bytes(1, time(o.made, 500_000_000)) : [], o.done ? bytes(7, time(o.done, 250_000_000)) : [], o.usage ? bytes(9, o.usage) : [],
  bytes(20, [...bytes(1, "traj"), ...bytes(4, o.cascade ?? CASCADE)]),
);
/** A generator row: the steps it produced (packed field 2), its prompt messages (1.2, never read), usage, retry copy, model. */
export const gen = (steps: number[], usage: number[], model?: string) => blob(
  bytes(2, steps.flatMap(varint)), bytes(4, "exec-id"),
  bytes(1, [...bytes(2, "private prompt text"), ...num(3, 1318), ...bytes(4, usage), ...bytes(17, bytes(2, usage)), ...(model ? bytes(19, model) : []), ...bytes(21, "Display Name")]),
);

/** An agy conversation database, shaped like agy's (WAL mode, the same tables), checkpointed and closed. */
export function agyDb(dir: string, name = CASCADE, workspace = PROJ, open = false) {
  const db = new DatabaseSync(join(dir, `${name}.db`));
  db.exec("pragma journal_mode=wal; create table steps (idx integer primary key, step_type integer not null default 0, status integer not null default 0, metadata blob, step_payload blob); create table gen_metadata (idx integer primary key, data blob, size integer not null default 0); create table trajectory_metadata_blob (id text primary key default 'main', data blob); create table trajectory_meta (trajectory_id text primary key, cascade_id text, trajectory_type integer, source integer);");
  db.prepare("insert into trajectory_metadata_blob values ('main', ?)").run(blob(bytes(1, bytes(1, pathToFileURL(workspace).href))));
  const s = db.prepare("insert into steps (idx, step_type, metadata, step_payload) values (?, ?, ?, ?)");
  const step = (o: Parameters<typeof agyStep>[0]) => agyStep({ cascade: name, ...o });
  s.run(0, 14, step({ made: 1792000000 }), Buffer.from("secret user prompt"));
  s.run(1, 15, step({ made: 1792000001, done: 1792000005, usage: stats({ input: 1200, output: 300, read: 4000, id: "resp-a" }) }), Buffer.from("secret reply"));
  s.run(2, 132, step({ made: 1792000005, done: 1792000006 }), Buffer.from("secret tool call"));
  // A planner step agy kept no generator row for: its model comes from another call with the same model number.
  s.run(3, 15, step({ made: 1792000006, done: 1792000009, usage: stats({ input: 50, output: 20, write: 7, read: 4100 }) }), null);
  // A failed request: a usage block with the model number and no tokens.
  s.run(4, 15, step({ made: 1792000010, done: 1792000011, usage: stats({}) }), null);
  // A usage block with no time, and a truncated blob: both skipped, neither recorded as zero.
  s.run(5, 15, step({ usage: stats({ input: 9, output: 9 }) }), null);
  s.run(6, 15, blob(bytes(9, stats({ input: 5, output: 5 }))).subarray(0, 6), null);
  const g = db.prepare("insert into gen_metadata (idx, data) values (?, ?)");
  g.run(0, gen([1, 2], stats({ input: 1200, output: 300, read: 4000, id: "resp-a" }), "gemini-test-flash"));
  g.run(1, gen([4], stats({}), undefined));
  if (!open) db.close();
  return db;
}
