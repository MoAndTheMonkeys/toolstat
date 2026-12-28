import { spawnSync } from 'node:child_process';
import { promises as fsp, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { JsonStore } from '../src/main/store';

const busy = (code: string) => Object.assign(new Error(`${code}: operation not permitted, rename`), { code });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
function open() {
  const dir = mkdtempSync(join(tmpdir(), 'toolstat-store-')), lines: Record<string, unknown>[] = [];
  const store = new JsonStore(dir, { write: (level, event, data) => lines.push({ level, event, ...data }) });
  return { dir, store, lines, disk: (name = 'a.json') => JSON.parse(readFileSync(join(dir, name), 'utf8')), failures: () => lines.filter((l) => l.event === 'store-write-failed') };
}
function blockRename() {
  const b = { until: Infinity }, rename = fsp.rename.bind(fsp);
  vi.spyOn(fsp, 'rename').mockImplementation((a, c) => Date.now() < b.until ? Promise.reject(busy('EPERM')) : rename(a, c));
  return b;
}

it('retries a rename another program blocks once, then lands the write', async () => {
  const x = open();
  const rename = fsp.rename.bind(fsp);
  const spy = vi.spyOn(fsp, 'rename').mockRejectedValueOnce(busy('EPERM')).mockImplementation(rename);
  await x.store.write('a.json', { n: 1 });
  expect(spy).toHaveBeenCalledTimes(2);
  expect(x.disk()).toEqual({ n: 1 });
  expect(readdirSync(x.dir)).toEqual(['a.json']);
  expect(x.failures()).toEqual([]);
});

it('gives up after five retries, rejects, logs the file and code, and leaves no temp file', async () => {
  const x = open();
  const spy = vi.spyOn(fsp, 'rename').mockRejectedValue(busy('EBUSY'));
  await expect(x.store.write('a.json', { n: 1 })).rejects.toMatchObject({ code: 'EBUSY' });
  expect(spy).toHaveBeenCalledTimes(6);
  expect(readdirSync(x.dir)).toEqual([]);
  expect(x.failures()).toEqual([{ level: 'error', event: 'store-write-failed', file: 'a.json', code: 'EBUSY' }]);
});

it('does not retry a rename that fails for another reason', async () => {
  const x = open();
  const spy = vi.spyOn(fsp, 'rename').mockRejectedValue(busy('ENOSPC'));
  await expect(x.store.write('a.json', { n: 1 })).rejects.toMatchObject({ code: 'ENOSPC' });
  expect(spy).toHaveBeenCalledTimes(1);
});

it('keeps the rename error when removing the temp file also fails', async () => {
  const x = open();
  vi.spyOn(fsp, 'rename').mockRejectedValue(busy('ENOSPC'));
  vi.spyOn(fsp, 'rm').mockRejectedValue(busy('EACCES'));
  await expect(x.store.write('a.json', { n: 1 })).rejects.toMatchObject({ code: 'ENOSPC' });
});

it('a kept write lands the newest data on its own once the block ends, with one failure line', async () => {
  const x = open(); await x.store.write('a.json', { n: 0 });
  const b = blockRename();
  await expect(x.store.write('a.json', { n: 1 }, { retry: true })).rejects.toMatchObject({ code: 'EPERM' });
  await expect(x.store.write('a.json', { n: 2 }, { retry: true })).rejects.toMatchObject({ code: 'EPERM' });
  expect(x.disk()).toEqual({ n: 0 });
  b.until = 0;
  await vi.waitFor(() => expect(x.disk()).toEqual({ n: 2 }), { timeout: 10_000 });
  expect(x.failures()).toHaveLength(1);
  expect(readdirSync(x.dir)).toEqual(['a.json']);
});

it('a newer write that lands is never overwritten by an older kept one', async () => {
  const x = open(); await x.store.write('a.json', { n: 0 });
  const b = blockRename();
  await expect(x.store.write('a.json', { n: 1 }, { retry: true })).rejects.toMatchObject({ code: 'EPERM' });
  const newer = x.store.write('a.json', { n: 2 });
  b.until = 0;
  await newer;
  await sleep(1500);
  expect(x.disk()).toEqual({ n: 2 });
});

it('a plain write that gives up is not retried in the background', async () => {
  const x = open(); await x.store.write('a.json', { n: 0 });
  const b = blockRename();
  await expect(x.store.write('a.json', { n: 1 })).rejects.toMatchObject({ code: 'EPERM' });
  b.until = 0;
  await sleep(1500);
  expect(x.disk()).toEqual({ n: 0 });
});

it('flush writes a kept value without waiting for the background retry', async () => {
  // The background retry's clock never moves here, so only flush can land the value.
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  const x = open(); await x.store.write('a.json', { n: 0 });
  const b = blockRename();
  await expect(x.store.write('a.json', { n: 1 }, { retry: true })).rejects.toMatchObject({ code: 'EPERM' });
  b.until = 0;
  await x.store.flush(10_000);
  expect(x.disk()).toEqual({ n: 1 });
});

it('flush keeps trying until a file released 1.5 s later takes the newest value', async () => {
  const x = open(); await x.store.write('a.json', { n: 0 });
  const b = blockRename();
  await expect(x.store.write('a.json', { n: 1 }, { retry: true })).rejects.toMatchObject({ code: 'EPERM' });
  const t = Date.now(); b.until = t + 1500;
  await x.store.flush(10_000);
  expect(x.disk()).toEqual({ n: 1 });
  expect(Date.now() - t).toBeLessThan(10_000);
});

it('flush gives up at its deadline when the file is never released', async () => {
  const x = open(); await x.store.write('a.json', { n: 0 });
  blockRename();
  await expect(x.store.write('a.json', { n: 1 }, { retry: true })).rejects.toMatchObject({ code: 'EPERM' });
  const t = Date.now();
  await x.store.flush(2000);
  expect(Date.now() - t).toBeGreaterThanOrEqual(1900);
  expect(Date.now() - t).toBeLessThan(2300);
  expect(x.disk()).toEqual({ n: 0 });
});

it('logs one failure and one recovery per burst, and again after a quiet minute', async () => {
  const x = open(); let now = 1_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  const rename = fsp.rename.bind(fsp); let block = true;
  vi.spyOn(fsp, 'rename').mockImplementation((a, b) => block ? Promise.reject(busy('ENOSPC')) : rename(a, b));
  await expect(x.store.write('a.json', { n: 1 })).rejects.toMatchObject({ code: 'ENOSPC' });
  block = false; await x.store.write('a.json', { n: 2 }); block = true;
  now += 59_000;
  await expect(x.store.write('a.json', { n: 3 })).rejects.toMatchObject({ code: 'ENOSPC' });
  block = false; await x.store.write('a.json', { n: 3 }); block = true;
  await expect(x.store.write('b.json', { n: 3 })).rejects.toMatchObject({ code: 'ENOSPC' });
  now += 60_000;
  await expect(x.store.write('a.json', { n: 4 })).rejects.toMatchObject({ code: 'ENOSPC' });
  expect(x.lines.map((l) => [l.event, l.file])).toEqual([
    ['store-write-failed', 'a.json'], ['store-write-recovered', 'a.json'], ['store-write-failed', 'b.json'], ['store-write-failed', 'a.json'],
  ]);
});

it('logs a new line when a failing file fails with another code', async () => {
  const x = open(); let code = 'ENOSPC';
  vi.spyOn(fsp, 'rename').mockImplementation(() => Promise.reject(busy(code)));
  await expect(x.store.write('a.json', { n: 1 })).rejects.toMatchObject({ code: 'ENOSPC' });
  await expect(x.store.write('a.json', { n: 2 })).rejects.toMatchObject({ code: 'ENOSPC' });
  code = 'EACCES';
  await expect(x.store.write('a.json', { n: 3 })).rejects.toMatchObject({ code: 'EACCES' });
  expect(x.failures().map((l) => l.code)).toEqual(['ENOSPC', 'EACCES']);
});

it('removes temp files a killed run left, and keeps the temp file of a live process and other files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'toolstat-store-')), gone = spawnSync(process.execPath, ['-e', '']).pid, live = process.ppid;
  const files = ['a.json', `a.json.${gone}.tmp`, `b.json.${live}.tmp`, 'notes.tmp'];
  for (const f of files) writeFileSync(join(dir, f), '{}');
  new JsonStore(dir);
  expect(readdirSync(dir).sort()).toEqual(['a.json', `b.json.${live}.tmp`, 'notes.tmp']);
});

/** A power cut soon after a write: the new name is on disk, and of the content only what was flushed before it. */
function powerCut() {
  const flushed = new Set<string>(), lost: string[] = [];
  const write = fsp.writeFile.bind(fsp), rename = fsp.rename.bind(fsp);
  vi.spyOn(fsp, 'writeFile').mockImplementation(async (p, data, o) => { await write(p, data, o); if (o && typeof o === 'object' && 'flush' in o && o.flush) flushed.add(String(p)); });
  vi.spyOn(fsp, 'rename').mockImplementation(async (a, b) => { await rename(a, b); if (!flushed.has(String(a))) lost.push(String(b)); });
  return () => { for (const p of lost) writeFileSync(p, Buffer.alloc(readFileSync(p).length)); };
}

it('a write that has landed survives a power cut', async () => {
  const x = open(), cut = powerCut();
  await x.store.write('limits.json', { n: 1 });
  cut();
  expect(new JsonStore(x.dir).read('limits.json', null)).toEqual({ n: 1 });
});

it('settings and dashboards come back from their second copy when the file is damaged or cannot be read', async () => {
  const x = open();
  for (const name of ['settings.json', 'dashboards.json']) {
    await x.store.write(name, { n: 1 });
    await x.store.write(name, { n: 2 });
    for (const damage of ['', '\0'.repeat(40), '{"n":', '[]']) {
      writeFileSync(join(x.dir, name), damage);
      const next = new JsonStore(x.dir, { write: (level, event, data) => x.lines.push({ level, event, ...data }) });
      expect(next.read(name, null, (v): v is { n: number } => !!v && !Array.isArray(v)), JSON.stringify(damage)).toEqual({ n: 2 });
    }
    expect(x.lines.at(-1)).toEqual({ level: 'error', event: 'store-second-copy', file: name });
  }
});

it('a file the person deleted starts afresh, whatever its second copy holds', async () => {
  const x = open();
  await x.store.write('settings.json', { n: 1 });
  rmSync(join(x.dir, 'settings.json'));
  expect(new JsonStore(x.dir).read('settings.json', 'afresh')).toBe('afresh');
});

it('a second copy that cannot be written does not fail the write itself', async () => {
  const x = open();
  mkdirSync(join(x.dir, 'settings.json.copy'));
  await x.store.write('settings.json', { n: 1 });
  expect(x.disk('settings.json')).toEqual({ n: 1 });
});
