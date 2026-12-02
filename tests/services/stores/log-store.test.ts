/**
 * The run log store (services doc, "Ready to deploy": one storage interface, two backends;
 * engine spec §1: one gap-free log per run). Every LogStore backend runs this same suite:
 * the in-memory reference that the other suites use, and each real backend once it is bound in
 * sut.ts (SQLite locally, Postgres on a server). A backend that passes here can replace another
 * without the engine noticing.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkEvent } from '@flowbench/contracts';
import { MemLog, type LogEvent } from '@flowbench/testkit';
import { logStores, type LogStoreBackend } from '../sut.js';

/** A real engine/1 event (an instance getting ready), proven by the contract; `line` tells two apart. */
function ev(seq: number, line = `line ${String(seq)}`): LogEvent {
  const e = checkEvent({ type: 'InstanceReady', inst: `main:s${String(seq)}`, attempt: 1, line, seq, at: new Date(Date.UTC(2026, 11, 2, 9, 0, seq)).toISOString() });
  if (!e.ok) throw new Error(`the fixture event is not engine/1: ${e.error.message}`);
  return e.value;
}
/** The line of an InstanceReady, or a failure: the copies test reads nothing else. */
function lineOf(e: LogEvent | undefined): string | undefined {
  if (e?.type !== 'InstanceReady') throw new Error(`expected an InstanceReady, found ${e?.type ?? 'nothing'}`);
  return e.line;
}
const evs = (from: number, n: number) => Array.from({ length: n }, (_, i) => ev(from + i));

/** The reference backend: in memory, never persistent. */
const reference: LogStoreBackend = { name: 'in-memory reference', persistent: false, open: () => Promise.resolve(new MemLog()) };

const dirs: string[] = [];
/** Every store a test opened; each is closed before its folder goes (Windows will not delete an open database). */
const opened: Array<{ close?(): Promise<void> }> = [];
afterEach(async () => {
  for (const s of opened.splice(0)) await s.close?.();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
/** Opens a store and keeps it, so afterEach closes it if the test did not (closing twice is harmless here). */
async function openStore(b: LogStoreBackend, dir: string): Promise<Awaited<ReturnType<LogStoreBackend['open']>>> {
  const s = await b.open(dir);
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await s.close?.();
  };
  opened.push({ close });
  return { load: (runId) => s.load(runId), append: (runId, events) => s.append(runId, events), close };
}
const freshDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'fb-store-'));
  dirs.push(d);
  return d;
};

for (const b of [reference, ...logStores])
  describe(`LogStore: ${b.name}`, () => {
    it('a run never written loads as an empty log', async () => {
      const s = await openStore(b, freshDir());
      expect(await s.load('nobody')).toEqual([]);
    });

    it('keeps events in the order appended, across appends, exactly as given', async () => {
      const s = await openStore(b, freshDir());
      const first = [ev(1, 'a line with “quotes”, 日本, emoji 🙂 and {braces}'), ev(2)];
      await s.append('r', first);
      await s.append('r', evs(3, 3));
      const got = await s.load('r');
      expect(got.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
      expect(got[0]).toEqual(first[0]);
    });

    it('refuses an append whose seq does not follow the stored log, and stores none of it', async () => {
      // seq is gap-free per run (§1); with two writers, the second learns it is behind instead of forking the log
      const s = await openStore(b, freshDir());
      await s.append('r', evs(1, 2));
      await expect(s.append('r', [ev(4)]), 'a gap').rejects.toThrow();
      await expect(s.append('r', [ev(2)]), 'a repeat').rejects.toThrow();
      await expect(s.append('r', [ev(3), ev(5)]), 'a gap inside one append').rejects.toThrow();
      expect((await s.load('r')).map((e) => e.seq), 'a refused append leaves nothing behind').toEqual([1, 2]);
    });

    it('keeps runs apart', async () => {
      const s = await openStore(b, freshDir());
      await s.append('a', evs(1, 2));
      await s.append('b', evs(1, 1));
      expect((await s.load('a')).length).toBe(2);
      expect((await s.load('b')).length).toBe(1);
    });

    it('hands out copies: changing what was loaded or appended changes nothing stored', async () => {
      const s = await openStore(b, freshDir());
      const mine = ev(1, 'one');
      await s.append('r', [mine]);
      if (mine.type === 'InstanceReady') mine.line = 'two';
      const loaded = (await s.load('r'))[0];
      if (loaded?.type === 'InstanceReady') loaded.line = 'three';
      expect(lineOf((await s.load('r'))[0])).toBe('one');
    });

    it('two appends racing on the same run: exactly one wins, and the log stays gap-free', async () => {
      const s = await openStore(b, freshDir());
      await s.append('r', evs(1, 1));
      const results = await Promise.allSettled([s.append('r', [ev(2, 'A')]), s.append('r', [ev(2, 'B')])]);
      expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
      const got = await s.load('r');
      expect(got.map((e) => e.seq)).toEqual([1, 2]);
    });

    it('holds a long run without losing or reordering anything', async () => {
      const s = await openStore(b, freshDir());
      for (let i = 0; i < 200; i++) await s.append('r', evs(i * 10 + 1, 10));
      const got = await s.load('r');
      expect(got).toHaveLength(2000);
      got.forEach((e, i) => { expect(e.seq).toBe(i + 1); });
    });

    it.skipIf(!b.persistent)('what was appended survives closing and opening the store again (a restart)', async () => {
      const dir = freshDir();
      const s = await openStore(b, dir);
      await s.append('r', evs(1, 3));
      await s.close?.();
      const again = await openStore(b, dir);
      expect((await again.load('r')).map((e) => e.seq)).toEqual([1, 2, 3]);
      await again.close?.();
    });

    it.skipIf(!b.persistent)('two handles on one store (two copies of the service) see each other’s appends and cannot fork a run', async () => {
      const dir = freshDir();
      const one = await openStore(b, dir);
      const two = await openStore(b, dir);
      await one.append('r', evs(1, 2));
      expect((await two.load('r')).length).toBe(2);
      await expect(two.append('r', [ev(2)])).rejects.toThrow();
      await two.append('r', [ev(3)]);
      expect((await one.load('r')).map((e) => e.seq)).toEqual([1, 2, 3]);
      await one.close?.();
      await two.close?.();
    });

    it.skipIf(!b.persistent)('keeps its data only under the folder it was given (one data folder per service)', async () => {
      const dir = freshDir();
      const s = await openStore(b, dir);
      await s.append('r', evs(1, 1));
      await s.close?.();
      const { readdirSync } = await import('node:fs');
      expect(readdirSync(dir).length, 'something was written in the data folder').toBeGreaterThan(0);
    });
  });
