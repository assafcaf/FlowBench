import { ENGINE_API_CONTRACT, ENGINE_API_LIMITS, checkEvent, type EngineEvent } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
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

  it('names the commits of its image and of the code it runs on /readyz, and leaves them out when nobody said (ADR-0055)', async () => {
    const built = await engine({ build: { image: 'abc1234', code: 'def5678' } });
    const plain = await engine();
    try {
      expect(await (await fetch(`${built.url}/readyz`)).json()).toMatchObject({ service: 'engine', build: 'abc1234', image: 'abc1234', code: 'def5678' });
      expect(await (await fetch(`${plain.url}/readyz`)).json()).not.toHaveProperty('build');
    } finally {
      await built.close();
      await plain.close();
    }
  });

  it('reports a first machine check that fails, and serves on', async () => {
    const e = await engine({ probe: () => Promise.reject(new Error('the agent would not start')) });
    try {
      expect((await e.get('/v1/runs')).status).toBe(200);
      expect(reported.splice(0)).toEqual([{ what: 'the first readiness check', error: new Error('the agent would not start') }]);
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
          c.enqueue(new Uint8Array(ENGINE_API_LIMITS.commandBytes));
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
      // a turn that works until it is told to stop, as an agent's does: the engine's close waits for it (FLOW-135)
      runner: (call) => {
        started();
        return new Promise((_, stop) => {
          call.ctx.signal.addEventListener('abort', () => {
            stop(new Error('Stopped.'));
          });
        });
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
      expect(JSON.stringify(failed.at(-1))).toContain('has no clone of the repository \\"demo\\". Add it from the Run dialog');
    } finally {
      await b.close();
    }
  });
});
