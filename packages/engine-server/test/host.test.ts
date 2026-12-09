import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { TurnCall, TurnEnd } from '@flowbench/engine-node';
import { SqliteLogStore } from '@flowbench/engine-node';
import { DEPLOYMENT_VAR, checkSetup } from '@flowbench/service-node';
import { REASONS, UPDATE_PENDING } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { REOPEN_LIMIT } from '../src/index.js';
import { TestClock, type TestEngine, agent, clone, command, engine, placeOf, reported, settled, sh, startBody, tmp, writingRunner } from './support.js';

/** A runner whose turns wait until the test lets them go. */
function heldRunner(): { runner: (c: TurnCall) => Promise<TurnEnd>; started: Promise<void>; go: () => void } {
  let started: () => void = () => undefined;
  let go: () => void = () => undefined;
  const s = new Promise<void>((r) => (started = r));
  const g = new Promise<void>((r) => (go = r));
  const inner = writingRunner();
  return {
    runner: async (c) => {
      started();
      await g;
      return inner(c);
    },
    started: s,
    go,
  };
}

describe('the runs an engine holds (ES2, ES8, ES11–ES16)', () => {
  it('a run works only in its own folder: the person\'s clone keeps its branch and has nothing new in it', async () => {
    const calls: TurnCall[] = [];
    const e = await engine({ runner: writingRunner(calls) });
    try {
      await e.send(command('start', 'run1', startBody(e.clone.base, [agent('write', { brief: { text: 'Read .work/runs/run1/plan.md.', outputs: ['write.md'], checks: [], params: [] } })])));
      await settled(e, 'run1');
      const dir = placeOf(e.cfg.dataDir, 'run1');
      expect(readdirSync(dir).sort()).toEqual(['checkout']);
      expect(calls[0]?.cwd).toBe(join(dir, 'checkout'));
      // the brief as the workflow wrote it: no path of this machine, and the run path names the run's files from the checkout (ADR-0038)
      expect(calls[0]?.text).toBe('Read .work/runs/run1/plan.md.');
      // the run's files are that folder of the checkout itself (W1)
      expect(lstatSync(join(dir, 'checkout', '.work', 'runs', 'run1')).isDirectory()).toBe(true);
      expect(existsSync(join(dir, 'checkout', 'write.md'))).toBe(true);
      expect(sh(e.clone.dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('main');
      expect(sh(e.clone.dir, 'status', '--porcelain').trim()).toBe('');
    } finally {
      await e.close();
    }
  });

  it('names on /readyz the steps it is working on, so an update waits for them (ADR-0055 item 5)', async () => {
    const held = heldRunner();
    const e = await engine({ runner: held.runner });
    const working = async (): Promise<unknown> => ((await (await fetch(`${e.url}/readyz`)).json()) as { working?: number }).working;
    try {
      expect(await working()).toBe(0);
      await e.send(command('start', 'run1', startBody(e.clone.base)));
      await held.started;
      expect(await working()).toBe(1);
      held.go();
      await settled(e, 'run1');
      expect(await working()).toBe(0);
    } finally {
      await e.close();
    }
  });

  it('a stopped run counts its turn only until the worker lets go, so an update never waits on it forever (FLOW-128)', async () => {
    const held = heldRunner();
    const e = await engine({ runner: held.runner });
    const working = async (): Promise<unknown> => ((await (await fetch(`${e.url}/readyz`)).json()) as { working?: number }).working;
    try {
      await e.send(command('start', 'run1', startBody(e.clone.base)));
      await held.started;
      expect((await e.send(command('stop', 'run1', {}))).status).toBe(200);
      // told to stop, the worker has not let go yet: it still works
      expect(await working()).toBe(1);
      held.go();
      await settled(e, 'run1');
      expect(e.host.get('run1')?.state.stopped).toBe(true);
      expect(await working()).toBe(0);
    } finally {
      await e.close();
    }
  });

  it('shutdown gives back a lease only once the run\'s worker has let go, so no other engine works in that checkout meanwhile (FLOW-135, ES3)', async () => {
    const held = heldRunner();
    const data = tmp('fb-data-');
    const c = clone();
    const clock = new TestClock();
    const a = await engine({ runner: held.runner, dataDir: data, clone: c, clock });
    const b = await engine({ dataDir: data, clone: c, clock, cfg: { instance: 'engine-B' } });
    try {
      await a.send(command('start', 'run1', startBody(c.base)));
      await held.started;
      const order: string[] = [];
      const closing = a.close().then(() => order.push('closed'));
      // A has told its worker to stop; the worker has not let go (this one does not hurry), and A keeps the lease
      for (let i = 0; i < 20; i++) await new Promise<void>((r) => setImmediate(r));
      await b.host.sweep();
      expect(b.host.holds('run1')).toBe(false);
      order.push('let go');
      held.go();
      await closing;
      expect(order).toEqual(['let go', 'closed']);
      // the lease is back: B takes the run at once, no lease ran out
      await b.host.sweep();
      expect(b.host.holds('run1')).toBe(true);
    } finally {
      await a.close();
      await b.close();
    }
  });

  it('while an update waits it answers reads, refuses new work with the reason, takes a stop, and lets a turn in flight finish (QA P16-1)', async () => {
    const held = heldRunner();
    let pending: string | undefined;
    const e = await engine({ runner: held.runner, pending: () => pending });
    try {
      await e.send(command('start', 'run1', startBody(e.clone.base)));
      await held.started;
      // the update arrives while a turn is in flight
      pending = 'deployment 2, this code needs 3';
      const ready = (await (await fetch(`${e.url}/readyz`)).json()) as { ready: boolean; pending?: string; working?: number };
      expect(ready).toMatchObject({ ready: true, pending: UPDATE_PENDING, working: 1 });
      // reads are answered
      const runs = await e.get('/v1/runs');
      expect(runs.status).toBe(200);
      expect((await e.get('/v1/runs/run1/events')).status).toBe(200);
      // new work is refused, with the reason and the words
      const refused = await e.send(command('start', 'run2', startBody(e.clone.base)));
      expect(refused).toEqual({ status: 503, body: { code: 'unavailable', message: UPDATE_PENDING, retryable: false, reason: REASONS.deploymentPending } });
      // the turn in flight finishes, and the run ends as it would have
      held.go();
      await settled(e, 'run1');
      const log = (await e.get('/v1/runs/run1/events')).body as { events: { type: string }[] };
      expect(log.events.at(-1)?.type).toBe('RunEnded');
      expect(e.host.get('run2')).toBeUndefined();
      // stopping work is still possible
      expect((await e.send(command('stop', 'run1', {}))).body).not.toMatchObject({ reason: REASONS.deploymentPending });
      // once the update is applied, work starts again
      pending = undefined;
      expect(await e.send(command('start', 'run3', startBody(e.clone.base, undefined, { place: { repo: 'demo', base: e.clone.base, branch: 'flowbench/run3' } })))).toMatchObject({ status: 200 });
      await settled(e, 'run3');
      expect(((await (await fetch(`${e.url}/readyz`)).json()) as { pending?: string }).pending).toBeUndefined();
    } finally {
      await e.close();
    }
  });

  it('a second engine on the same store cannot act on a run the first holds, and names the holder', async () => {
    const held = heldRunner();
    const data = tmp('fb-data-');
    const c = clone();
    const clock = new TestClock();
    const a = await engine({ runner: held.runner, dataDir: data, clone: c, clock });
    const b = await engine({ dataDir: data, clone: c, clock, cfg: { instance: 'engine-B' } });
    try {
      await a.send(command('start', 'run1', startBody(c.base)));
      await held.started;
      expect(await b.send(command('stop', 'run1', {}))).toEqual({ status: 503, body: { code: 'unavailable', message: expect.stringContaining('held by another engine (engine-A)') as string, retryable: true, details: { holder: 'engine-A' } } });
      // a start of a run held elsewhere is refused the same way, never a second RunStarted
      expect((await b.send(command('start', 'run1', startBody(c.base)))).status).toBe(503);
      expect((await b.get('/v1/runs/run1/stream')).status).toBe(503);
      held.go();
      await settled(a, 'run1');
    } finally {
      await a.close();
      await b.close();
    }
  });

  /** D6: a turn that began before the takeover halts, saying so; the person's Retry runs it again, and the run ends. */
  async function retryHalted(e: TestEngine): Promise<void> {
    const insts = e.host.get('run1')?.state.insts ?? new Map<string, { status: string }>();
    const halted = [...insts.entries()].filter(([, st]) => st.status === 'halted').map(([inst]) => inst);
    expect(halted).toEqual(['main:write']);
    expect((await e.get('/v1/runs')).body).toMatchObject({ runs: [{ runId: 'run1', status: 'halted' }] });
    expect((await e.send(command('retry', 'run1', { inst: 'main:write' }))).status).toBe(200);
    await settled(e, 'run1');
    expect((await e.get('/v1/runs')).body).toMatchObject({ runs: [{ runId: 'run1', status: 'ended' }] });
  }

  it('an engine that stops gives its runs back, and another takes them over; a turn that had begun waits for the person (ES3, ES14, D6)', async () => {
    const held = heldRunner();
    const data = tmp('fb-data-');
    const c = clone();
    const clock = new TestClock();
    const a = await engine({ runner: held.runner, dataDir: data, clone: c, clock });
    await a.send(command('start', 'run1', startBody(c.base)));
    await held.started;
    // A shuts down: its turn, told to stop, ends, and only then does A give the run back (FLOW-135)
    const closing = a.close();
    held.go();
    await closing;
    const b = await engine({ dataDir: data, clone: c, clock, cfg: { instance: 'engine-B' } });
    try {
      await settled(b, 'run1');
      await retryHalted(b);
    } finally {
      await b.close();
    }
  });

  it('an engine refused for another deployment touches no run: the runs wait as they were and go on when the right setup starts (ADR-0055 item 5)', async () => {
    const held = heldRunner();
    const data = tmp('fb-data-');
    const c = clone();
    const clock = new TestClock();
    let ended: () => void = () => undefined;
    const late = new Promise<void>((r) => (ended = r));
    const runner = async (call: TurnCall): Promise<TurnEnd> => {
      const end = await held.runner(call);
      ended();
      return end;
    };
    const a = await engine({ runner, dataDir: data, clone: c, clock });
    await a.send(command('start', 'run1', startBody(c.base)));
    await held.started;
    // the stack is taken down for an update: the old engine gives its runs back (ES3)
    const closing = a.close();
    held.go();
    await closing;
    await late; // the old engine's last turn has finished writing
    const files = (): Record<string, string> => Object.fromEntries(readdirSync(data, { recursive: true, encoding: 'utf8' }).filter((f) => lstatSync(join(data, f)).isFile()).sort().map((f) => [f, readFileSync(join(data, f)).toString('base64')]));
    const before = files();
    // it comes back under a setup it cannot read: main.ts refuses before it opens anything
    const said: string[] = [];
    const refused = await checkSetup({ service: 'engine', version: 'engine-api/1.0', env: { FLOWBENCH_OWN: '1', [DEPLOYMENT_VAR]: 'old', FLOWBENCH_ENGINE_PORT: '0' }, prefix: 'FLOWBENCH_ENGINE_', host: '127.0.0.1', port: 0, log: (w: string) => said.push(w), until: Promise.resolve() });
    expect(refused).toBe('refused');
    expect(said).toHaveLength(1);
    expect(files()).toEqual(before);
    // the right setup starts: the run is opened again, nothing was cancelled, and the turn that had begun waits for the person (D6)
    const b = await engine({ dataDir: data, clone: c, clock, cfg: { instance: 'engine-B' } });
    try {
      await settled(b, 'run1');
      await retryHalted(b);
      const log = new SqliteLogStore(join(data, 'engine.db'));
      const types = (await log.load('run1')).map((l) => (l as { type: string }).type);
      log.close();
      expect(types.filter((t) => /Stop|Cancel/u.test(t))).toEqual([]);
      expect(types.at(-1)).toBe('RunEnded');
    } finally {
      await b.close();
    }
  });

  it('a crashed engine\'s runs are taken over once its lease runs out, and the old engine can no longer write (ES12–ES14)', async () => {
    const held = heldRunner();
    const data = tmp('fb-data-');
    const c = clone();
    const clock = new TestClock();
    const a = await engine({ runner: held.runner, dataDir: data, clone: c, clock });
    const b = await engine({ dataDir: data, clone: c, clock, cfg: { instance: 'engine-B' } });
    try {
      await a.send(command('start', 'run1', startBody(c.base)));
      await held.started;
      await b.host.sweep();
      expect(b.host.holds('run1')).toBe(false);
      // A goes quiet (no renewals); its lease runs out; B takes the run over
      clock.t += a.cfg.leaseMs + 1;
      await b.host.sweep();
      expect(b.host.holds('run1')).toBe(true);
      await settled(b, 'run1');
      // A's turn ends late: its answer cannot be written, and A lets go of the run
      held.go();
      await a.host.get('run1')?.settled();
      await a.host.renew();
      expect(a.host.holds('run1')).toBe(false);
      const taken = reported.splice(0).map((r) => r.what);
      expect(taken).toContain('Run run1 was taken over by engine-B; this engine let go of it');
      await retryHalted(b);
      const log = new SqliteLogStore(join(data, 'engine.db'));
      const types = (await log.load('run1')).map((l) => (l as { type: string }).type);
      log.close();
      expect(types.filter((t) => t === 'RunStarted')).toHaveLength(1);
      expect(types.at(-1)).toBe('RunEnded');
    } finally {
      await a.close();
      await b.close();
    }
  });

  it('a start that is refused gives its lease back, so the run can be started again', async () => {
    const e = await engine();
    try {
      expect((await e.send(command('start', 'run1', { ...startBody(e.clone.base), plan: { format: 'nope' } }))).status).toBe(400);
      expect(e.host.holds('run1')).toBe(false);
      expect((await e.send(command('start', 'run1', startBody(e.clone.base)))).status).toBe(200);
      await settled(e, 'run1');
    } finally {
      await e.close();
    }
  });

  it('refuses commands while it shuts down', async () => {
    const e = await engine();
    await e.close();
    expect(await e.host.command(command('stop', 'run1', {}))).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(REOPEN_LIMIT.count).toBe(3);
  });
});
