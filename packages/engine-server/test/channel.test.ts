import { WORKER_CONTRACT, WORKER_SERVICE, type EffectInput, type EffectResult, type RunPlace } from '@flowbench/contracts';
import type { WorkerCtx, Workers } from '@flowbench/engine';
import { describe, expect, it } from 'vitest';
import { remoteWorkers, serveWorkers, type Channel } from '../src/index.js';

/** Two ends of an in-order channel; each message is delivered on a later microtask, as a real one would be. */
function pipe(): { engine: Channel & { sent: unknown[] }; worker: Channel & { sent: unknown[] } } {
  const make = (): Channel & { sent: unknown[]; receive: ((m: unknown) => void) | undefined; peer: { receive: ((m: unknown) => void) | undefined } | undefined } => ({
    sent: [],
    receive: undefined,
    peer: undefined,
    send(m) {
      this.sent.push(m);
      const to = this.peer;
      const copy: unknown = JSON.parse(JSON.stringify(m));
      queueMicrotask(() => to?.receive?.(copy));
    },
    onMessage(r) {
      this.receive = r;
    },
  });
  const engine = make();
  const worker = make();
  engine.peer = worker;
  worker.peer = engine;
  return { engine, worker };
}

const pinned: { harness: string; place: RunPlace } = { harness: `sha256:${'0'.repeat(64)}`, place: { repo: 'demo', base: 'a'.repeat(40), branch: 'b' } };
const turn: EffectInput = { kind: 'turn', inst: 'main:a', agent: 'a', step: 'a', fresh: true, prompt: 'p', outputs: [] };
const done: EffectResult = { kind: 'turn', stopReason: 'end_turn', last: 'ok', hashes: {} };

interface Seen {
  reports: unknown[];
  asked: unknown[];
  steer: ((t: string) => boolean) | undefined;
}

function ctx(id: string, signal = new AbortController().signal, answer = 'allow'): WorkerCtx & Seen {
  const seen: Seen = { reports: [], asked: [], steer: undefined };
  return Object.assign(seen, {
    runId: 'r1',
    id,
    pinned,
    signal,
    progress: (p: unknown) => seen.reports.push(p),
    permission: (p: unknown) => (seen.asked.push(p), Promise.resolve(answer)),
    onMessage: (take: (t: string) => boolean) => {
      seen.steer = take;
    },
  });
}

function collect(): { report: (what: string, e: unknown) => void; all: string[] } {
  const all: string[] = [];
  return { all, report: (what, e) => all.push(`${what}: ${e instanceof Error ? e.message : String(e)}`) };
}

/** What a careless worker may reject with: not an Error. */
const notAnError: unknown = 'plain';

describe('workers over the worker/1 contract (ES19, F16)', () => {
  it('carries an effect, its progress, a permission and its answer, and steering, both ways', async () => {
    const { engine, worker } = pipe();
    const r = collect();
    const steered: string[] = [];
    const real: Workers = {
      async perform(e, c) {
        expect(e).toEqual(turn);
        expect(c.pinned).toEqual(pinned);
        c.progress({ kind: 'text', text: 'working' });
        c.onMessage((t) => (steered.push(t), true));
        const chose = await c.permission({ title: 'Write?', options: [{ id: 'allow', label: 'Allow' }] });
        return { ...done, last: `chose ${String(chose)}; steered ${steered.join(',')}` };
      },
    };
    serveWorkers(worker, real, 'test worker', r.report);
    const remote = remoteWorkers(engine, r.report);
    const c = ctx('e1');
    const pending = remote.perform(turn, c);
    // steer as soon as the worker says it can take words
    for (;;) {
      await Promise.resolve();
      if (c.steer !== undefined) break;
    }
    expect(c.steer('go left')).toBe(true);
    const out = await pending;
    expect(c.reports).toEqual([{ kind: 'text', text: 'working' }]);
    expect(c.asked).toEqual([{ title: 'Write?', options: [{ id: 'allow', label: 'Allow' }] }]);
    expect(out).toEqual({ ...done, last: 'chose allow; steered go left' });
    expect(worker.sent[0]).toEqual({ type: 'hello', service: WORKER_SERVICE, contract: WORKER_CONTRACT, client: 'test worker', capabilities: [] });
    expect(engine.sent[0]).toEqual({ type: 'welcome', contract: WORKER_CONTRACT });
    expect(r.all).toEqual([]);
  });

  it('a worker failure fails the call with its words, and an abort reaches the worker', async () => {
    const { engine, worker } = pipe();
    const r = collect();
    let stopped = false;
    let started: () => void = () => undefined;
    const working = new Promise<void>((res) => (started = res));
    serveWorkers(
      worker,
      {
        perform: (e, c) =>
          e.kind === 'commit'
            ? Promise.reject(new Error('nothing to commit'))
            : e.kind === 'work'
              ? Promise.resolve().then((): never => {
                  throw notAnError;
                })
              : new Promise<EffectResult>((_r, reject) => {
                  c.signal.addEventListener('abort', () => {
                    stopped = true;
                    reject(new Error('Stopped.'));
                  });
                  started();
                }),
      },
      'w',
      r.report,
    );
    const remote = remoteWorkers(engine, r.report);
    await expect(remote.perform({ kind: 'commit', message: 'm' }, ctx('e1'))).rejects.toThrow('nothing to commit');
    await expect(remote.perform({ kind: 'work' }, ctx('e3'))).rejects.toThrow('The worker failed: plain');
    const stop = new AbortController();
    const long = remote.perform(turn, ctx('e2', stop.signal));
    await working;
    stop.abort();
    await expect(long).rejects.toThrow('Stopped.');
    expect(stopped).toBe(true);
    expect(r.all).toEqual([]);
  });

  it('refuses a worker that speaks another major, and every call fails naming both contracts', async () => {
    const { engine, worker } = pipe();
    const r = collect();
    const remote = remoteWorkers(engine, r.report);
    worker.onMessage(() => undefined);
    worker.send({ type: 'hello', service: WORKER_SERVICE, contract: 'worker/2.0', client: 'new', capabilities: [] });
    await expect(remote.perform(turn, ctx('e1'))).rejects.toThrow(/worker\/2\.0[\s\S]*worker\/1\.0|worker\/1\.0[\s\S]*worker\/2\.0/);
    expect(engine.sent[0]).toMatchObject({ type: 'refused' });
  });

  it('refuses a hello with the wrong shape', async () => {
    const { engine, worker } = pipe();
    const remote = remoteWorkers(engine, collect().report);
    worker.onMessage(() => undefined);
    worker.send({ type: 'hello', contract: 7 });
    await expect(remote.perform(turn, ctx('e1'))).rejects.toThrow('The worker said hello in a shape worker/1 does not have.');
  });

  it('a message that breaks the contract fails the call it names, or is reported; late messages are dropped', async () => {
    const { engine, worker } = pipe();
    const r = collect();
    const remote = remoteWorkers(engine, r.report);
    const fromWorker: unknown[] = [];
    worker.onMessage((m) => fromWorker.push(m));
    worker.send({ type: 'hello', service: WORKER_SERVICE, contract: WORKER_CONTRACT, client: 'fake', capabilities: [] });
    const c = ctx('e1');
    const call = remote.perform(turn, c);
    for (;;) {
      await Promise.resolve();
      if (fromWorker.some((m) => (m as { type: string }).type === 'perform')) break;
    }
    worker.send({ type: 'steerable', call: 'e1', steerable: false });
    worker.send({ type: 'progress', call: 'e1', progress: { kind: 'permission' } });
    await expect(call).rejects.toThrow(/^The worker broke worker\/1: /);
    worker.send({ type: 'done', call: 'e1', result: done }); // late: dropped
    worker.send({ type: 'nonsense' });
    worker.send({ type: 'done', call: 'e1', result: 'bad' });
    await Promise.resolve();
    await Promise.resolve();
    expect(c.steer?.('x')).toBe(false);
    // both name no call that is still open: the junk names none, the bad `done` names one already answered
    expect(r.all).toHaveLength(2);
    for (const line of r.all) expect(line).toMatch(/^A worker message that breaks worker\/1 and names no open call/);
  });

  it('the worker side reports what breaks the contract, the refusal, and answers one call once', async () => {
    const { engine, worker } = pipe();
    const r = collect();
    let performs = 0;
    serveWorkers(worker, { perform: () => (performs++, new Promise<EffectResult>(() => undefined)) }, 'w', r.report);
    engine.onMessage(() => undefined);
    const perform = { type: 'perform', call: 'e1', runId: 'r1', effect: turn, pinned };
    engine.send(perform);
    engine.send(perform);
    engine.send({ type: 'answer', call: 'none', ask: 1 });
    engine.send({ type: 'steer', call: 'e1', text: 'no taker yet' });
    engine.send({ type: 'welcome', contract: WORKER_CONTRACT });
    engine.send({ type: 'refused', message: 'too old' });
    engine.send({ type: 'perform' });
    engine.send({ type: 'perform', call: 'e9', runId: 'r1', effect: { kind: 'nope' }, pinned });
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(performs).toBe(1);
    expect(r.all).toEqual(['The engine refused this worker: too old', expect.stringMatching(/^An engine message that breaks worker\/1 and names no call/)]);
    expect(worker.sent.at(-1)).toMatchObject({ type: 'failed', call: 'e9', error: expect.stringMatching(/^The engine broke worker\/1: /) as unknown });
  });

  it('a permission the engine cannot ask is reported, and the call goes on', async () => {
    const { engine, worker } = pipe();
    const r = collect();
    let release: (v: EffectResult) => void = () => undefined;
    serveWorkers(
      worker,
      {
        perform: (_e, c) => {
          void c.permission({ title: 'May I?', options: [{ id: 'y', label: 'Yes' }] });
          return new Promise<EffectResult>((res) => (release = res));
        },
      },
      'w',
      r.report,
    );
    const remote = remoteWorkers(engine, r.report);
    const c = ctx('e1');
    c.permission = () => Promise.reject(new Error('no one to ask'));
    const call = remote.perform(turn, c);
    for (;;) {
      await Promise.resolve();
      if (r.all.length > 0) break;
    }
    release(done);
    await expect(call).resolves.toEqual(done);
    expect(r.all).toEqual(['A permission of call e1: no one to ask']);
  });
});
