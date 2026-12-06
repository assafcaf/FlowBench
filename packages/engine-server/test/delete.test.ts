/** Deleting a run that has ended (ES26): its folder, its branches when asked, then its log. */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { EngineEvent } from '@flowbench/contracts';
import { SqliteLogStore } from '@flowbench/engine-node';
import { describe, expect, it } from 'vitest';
import { RunHost, type HostOptions } from '../src/index.js';
import { TestClock, command, engine, placeOf, settled, sh, startBody, tmp } from './support.js';

const BASE = 'a'.repeat(40);

function host(store: SqliteLogStore, clear: HostOptions['clear'], clock = new TestClock()): RunHost {
  return new RunHost({
    folderOf: (runId) => `/data/places/${runId}`,
    store,
    workers: () => ({ perform: () => new Promise<never>(() => undefined) }),
    clock,
    leaseMs: 30_000,
    report: () => undefined,
    admit: () => Promise.resolve({ ok: true, value: undefined }),
    clear,
  });
}

/** A `clear` that records what it was asked. */
function recorder(): { asked: Array<[string, string | undefined, readonly string[]]>; clear: HostOptions['clear'] } {
  const asked: Array<[string, string | undefined, readonly string[]]> = [];
  return {
    asked,
    clear: (runId, repo, branches) => {
      asked.push([runId, repo, branches]);
      return Promise.resolve({ files: true, branches: [...branches] });
    },
  };
}

describe('deleting a run (ES26)', () => {
  it('refuses a run that has not ended, removing nothing', async () => {
    const store = new SqliteLogStore(':memory:', { owner: 'A' });
    const r = recorder();
    const h = host(store, r.clear);
    await h.command(command('start', 'r1', startBody(BASE)));
    expect(await h.remove('r1', true)).toMatchObject({ ok: false, error: { code: 'conflict', message: 'Run r1 has not ended. Abandon it first, then delete it.' } });
    await h.command(command('stop', 'r1', {}));
    expect(await h.remove('r1', false)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(r.asked).toEqual([]);
    expect(h.holds('r1')).toBe(true);
    await h.close();
  });

  it('deletes an ended run: its branches read from its own log when asked, then its log; asked again it removes nothing more', async () => {
    const store = new SqliteLogStore(':memory:', { owner: 'A' });
    const r = recorder();
    const h = host(store, r.clear);
    await h.command(command('start', 'r1', startBody(BASE)));
    await h.command(command('abandon', 'r1', { why: 'done with it' }));
    await h.close();
    // the same log with an attempt's worktree and two saves, as a run records them, before it ended
    const kept = (await store.load('r1')) as EngineEvent[];
    const end = kept.at(-1) as EngineEvent;
    const at = end.at;
    const n = kept.length;
    const log = new SqliteLogStore(':memory:', { owner: 'A' });
    await log.acquire('r1', 0, 1e12);
    await log.append('r1', [
      ...kept.slice(0, -1),
      { seq: n, at, type: 'EffectDone', id: 'e1', result: { kind: 'worktree', dir: '/x', branch: 'flowbench/r1-write-a1' } },
      { seq: n + 1, at, type: 'EffectDone', id: 'e2', result: { kind: 'save', branch: 'flowbench/r1-write-a1' } },
      { seq: n + 2, at, type: 'EffectDone', id: 'e3', result: { kind: 'save', branch: null } },
      { ...end, seq: n + 3 },
    ] as unknown as EngineEvent[]);
    const h2 = host(log, r.clear);
    const lines = n + 3;
    expect(await h2.remove('r1', true)).toEqual({ ok: true, value: { runId: 'r1', removed: { lines, files: true, branches: ['flowbench/run', 'flowbench/r1-write-a1'] } } });
    expect(r.asked).toEqual([['r1', 'demo', ['flowbench/run', 'flowbench/r1-write-a1']]]);
    expect(await h2.lookup(['r1'])).toEqual([]);
    expect(await log.holder('r1')).toBeUndefined();
    // gone: the repository is no longer known, so nothing is asked of it
    expect(await h2.remove('r1', true)).toEqual({ ok: true, value: { runId: 'r1', removed: { lines: 0, files: true, branches: [] } } });
    expect(r.asked.at(-1)).toEqual(['r1', undefined, []]);
    await h2.close();
  });

  it('keeps the branches unless asked, and keeps the log when the folder or a branch cannot go', async () => {
    const store = new SqliteLogStore(':memory:', { owner: 'A' });
    let fails = true;
    const h = host(store, (_id, _repo, branches) => (fails ? Promise.reject(new Error('Could not delete the branch flowbench/run: checked out')) : Promise.resolve({ files: true, branches: [...branches] })));
    await h.command(command('start', 'r1', startBody(BASE)));
    await h.command(command('abandon', 'r1', { why: 'x' }));
    expect(h.holds('r1')).toBe(true);
    expect(await h.remove('r1', true)).toEqual({ ok: false, error: { code: 'refused', message: 'Run r1 was not deleted: Could not delete the branch flowbench/run: checked out', retryable: false } });
    expect((await store.load('r1')).length).toBeGreaterThan(0);
    fails = false;
    expect(await h.remove('r1', false)).toMatchObject({ ok: true, value: { removed: { branches: [] } } });
    // the run it held was closed before its folder went
    expect(h.holds('r1')).toBe(false);
    await h.close();
  });

  it('refuses a log with a line that is not an event, and anything while shutting down', async () => {
    const store = new SqliteLogStore(':memory:', { owner: 'A' });
    const r = recorder();
    await store.acquire('rx', 0, 1e12);
    await store.append('rx', [{ seq: 1, at: '2026-12-02T10:00:00.000Z', type: 'Nonsense' } as unknown as EngineEvent]);
    const h = host(store, r.clear);
    expect(await h.remove('rx', false)).toMatchObject({ ok: false, error: { code: 'refused', message: expect.stringContaining('line 1 of its log is not a valid event') as string } });
    await h.close();
    expect(await h.remove('rx', false)).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(r.asked).toEqual([]);
  });

  it('an engine that still holds the deleted run lets go of it on its next renewal', async () => {
    const path = join(tmp(), 'engine.db');
    const clock = new TestClock();
    const a = host(new SqliteLogStore(path, { owner: 'A' }), recorder().clear, clock);
    await a.command(command('start', 'r1', startBody(BASE)));
    await a.command(command('abandon', 'r1', { why: 'x' }));
    const b = host(new SqliteLogStore(path, { owner: 'B' }), recorder().clear, clock);
    expect(await b.remove('r1', false)).toMatchObject({ ok: true });
    await a.renew();
    expect(a.holds('r1')).toBe(false);
    await a.close();
    await b.close();
  });

  it('over HTTP: removes the folder, the run branch when asked', async () => {
    const e = await engine();
    try {
      await e.send(command('start', 'run1', startBody(e.clone.base)));
      await settled(e, 'run1');
      const dir = placeOf(e.cfg.dataDir, 'run1');
      expect(existsSync(dir)).toBe(true);
      expect(e.host.get('run1')?.state.ended).toBeTruthy();
      expect(await e.del('/v1/runs/run1?branches=maybe')).toMatchObject({ status: 400 });
      expect(await e.del('/v1/runs/run1?branches=true')).toMatchObject({ status: 200, body: { runId: 'run1', removed: { files: true, branches: ['flowbench/run'] } } });
      expect(existsSync(dir)).toBe(false);
      expect(sh(e.clone.dir, 'branch', '--list', 'flowbench/run').trim()).toBe('');
      expect(await e.get('/v1/runs/run1/files')).toMatchObject({ status: 404 });
      expect(await e.del('/v1/runs/run1')).toMatchObject({ status: 200, body: { removed: { lines: 0, files: false, branches: [] } } });
      expect(await e.get('/v1/runs/run1')).toMatchObject({ status: 404, body: { reason: 'no-such-run' } });
      expect((await e.del('/v1/runs/bad%20id')).status).toBe(400);
    } finally {
      await e.close();
    }
  });
});
