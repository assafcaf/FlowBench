import { ENGINE_API_CONTRACT, ENGINE_API_LIMITS, checkEvent, type EngineEvent } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { urlOf } from '../src/index.js';
import { TOKEN, clone, command, engine, reported, settled, startBody, tmp } from './support.js';

const auth = { authorization: `Bearer ${TOKEN}`, 'flowbench-contract': ENGINE_API_CONTRACT };

describe('the engine at its edges', () => {
  it('answers 500 and reports when it fails while answering, and when its own readiness checks clash', async () => {
    const e = await engine({ ready: { name: 'store', ok: true } });
    try {
      const r = await fetch(`${e.url}/readyz`);
      expect(r.status).toBe(500);
      expect(await r.json()).toMatchObject({ code: 'unavailable', retryable: true });
      e.host.list = () => Promise.reject(new Error('the disk is gone'));
      expect((await e.get('/v1/runs')).status).toBe(500);
      expect(reported.splice(0).map((x) => x.what)).toEqual(['GET /readyz', 'GET /v1/runs']);
    } finally {
      await e.close();
    }
  });

  it('refuses a stored line that is not an event, and every wrong method, run id and body', async () => {
    const e = await engine();
    try {
      expect((await e.get('/v1/runs/..%2Fx/events')).status).toBe(400);
      for (const p of ['/v1/runs', '/v1/runs/r1/events']) expect((await fetch(`${e.url}${p}`, { method: 'POST', headers: auth, body: '{}' })).status).toBe(405);
      expect((await fetch(`${e.url}/v1/hello`, { method: 'POST', headers: auth, body: '{' })).status).toBe(400);
      // a body that says nothing of its size and grows past the bound
      const big = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new Uint8Array(ENGINE_API_LIMITS.bodyBytes));
          c.enqueue(new Uint8Array(16));
          c.close();
        },
      });
      const r = await fetch(`${e.url}/v1/commands`, { method: 'POST', headers: auth, body: big, duplex: 'half' });
      expect(r.status).toBe(413);
      e.host.page = () => Promise.resolve([{ seq: 1, nope: true }]);
      expect((await e.get('/v1/runs/r1/events')).status).toBe(500);
      expect(reported.splice(0).map((x) => x.what)).toEqual(['GET /v1/runs/r1/events']);
    } finally {
      await e.close();
    }
  });

  it('runs its timers: renewing, sweeping and forgetting old keys; a timer that fails is reported', async () => {
    const e = await engine();
    try {
      expect(e.timers.map((t) => t.ms)).toEqual([10_000, 30_000, 3_600_000]);
      await e.send(command('start', 'r1', startBody(e.clone.base)));
      await settled(e, 'r1');
      for (const t of e.timers) t.f();
      let failed: (v: unknown) => void = () => undefined;
      const seen = new Promise((r) => (failed = r));
      e.host.renew = () => Promise.reject(new Error('no store'));
      const report = reported.push.bind(reported);
      reported.push = (...items) => (failed(items[0]?.what), report(...items));
      e.fire(10_000);
      expect(await seen).toBe('A timer of the engine failed');
      reported.push = report;
      reported.splice(0);
    } finally {
      await e.close();
    }
    expect(e.timers.every((t) => t.stopped)).toBe(true);
  });

  it('a run whose repository the engine no longer has fails its next step, naming the setting', async () => {
    const c = clone();
    const dataDir = tmp('fb-data-');
    let started: () => void = () => undefined;
    const working = new Promise<void>((r) => (started = r));
    const a = await engine({
      clone: c,
      dataDir,
      runner: () => {
        started();
        return new Promise(() => undefined);
      },
    });
    await a.send(command('start', 'r1', startBody(c.base)));
    await working;
    await a.close();
    const b = await engine({ clone: c, dataDir, cfg: { repos: {} } });
    try {
      await settled(b, 'r1');
      // the turn that had begun halts (D6); its Retry needs the clone the engine no longer has
      expect((await b.send(command('retry', 'r1', { inst: 'main:write' }))).status).toBe(200);
      await settled(b, 'r1');
      const page = await b.get('/v1/runs/r1/events');
      const failed = (page.body as { events: unknown[] }).events.map((l) => checkEvent(l)).flatMap((x) => (x.ok ? [x.value] : [])).filter((x: EngineEvent) => x.type === 'EffectFailed');
      expect(JSON.stringify(failed.at(-1))).toContain('has no clone of the repository \\"demo\\". Add it to FLOWBENCH_ENGINE_REPOS.');
    } finally {
      await b.close();
    }
  });

  it('names where it listens, and refuses an address that is not TCP', () => {
    expect(urlOf({ address: '::1', family: 'IPv6', port: 1 })).toBe('http://[::1]:1');
    expect(urlOf({ address: '127.0.0.1', family: 'IPv4', port: 2 })).toBe('http://127.0.0.1:2');
    expect(() => urlOf('/tmp/pipe')).toThrow('not listening on a TCP port');
    expect(() => urlOf(null)).toThrow('not listening on a TCP port');
  });
});
