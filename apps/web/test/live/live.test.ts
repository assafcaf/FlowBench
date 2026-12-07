/**
 * The browser's one live stream (ADR-0050): tabs ask the host for topics by reader; the host
 * shares one link; a tab that goes is noticed; a new host gets every reader again from where it is;
 * and the lint rule keeps every other stream out of the web app.
 */
import { ESLint } from 'eslint';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { TopicFrame } from '@flowbench/gateway-client';
import { Host, backoffMs } from '../../src/live/host';
import { HELLO_MS, TabClient, connect, type LiveEnv, type LiveState } from '../../src/live/index';
import { hostMsg, tabLock, tabMsg, type HostMsg, type TabMsg } from '../../src/live/protocol';

/** A Gateway whose live endpoint the test writes to. */
class Gateway {
  readonly changes: Array<{ subscribe: Array<{ topic: string; after: number }>; unsubscribe: string[] }> = [];
  opens = 0;
  private ctl: ReadableStreamDefaultController<Uint8Array> | undefined;
  readonly fetch = (url: string, init: RequestInit): Promise<Response> => {
    if (init.method === 'POST') {
      this.changes.push(JSON.parse(String(init.body)) as Gateway['changes'][number]);
      return Promise.resolve(new Response('{"topics":[]}', { status: 200 }));
    }
    expect(url).toBe('/__flowbench/gateway/v1/live');
    expect(new Headers(init.headers).get('flowbench-client')).toBe('web');
    this.opens++;
    return Promise.resolve(new Response(new ReadableStream<Uint8Array>({ start: (c) => { this.ctl = c; } }), { status: 200 }));
  };
  write(event: string, data: unknown): void {
    this.ctl?.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  }
}

const turn = (): Promise<void> => new Promise<void>((r) => setImmediate(r));
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 2000 && !done(); i++) await turn();
  if (!done()) throw new Error('never');
}

/** A lock manager whose locks the test releases by hand. */
function locks(): { m: Pick<LockManager, 'request'>; release: (name: string) => Promise<void> } {
  const held = new Map<string, () => Promise<void>>();
  return {
    m: {
      request: ((name: string, cb: () => unknown) => {
        held.set(name, async () => {
          await cb();
        });
        return Promise.resolve();
      }) as unknown as LockManager['request'],
    },
    release: async (name) => {
      await held.get(name)?.();
    },
  };
}

describe('the live host (ADR-0050)', () => {
  it('serves many tabs from one stream: each reader its own position, one subscription per topic', async () => {
    const g = new Gateway();
    const l = locks();
    const host = new Host({ fetch: g.fetch, wait: () => turn(), locks: l.m });
    const heard: Record<string, HostMsg[]> = { a: [], b: [] };
    const post = (tab: string) => (m: HostMsg) => heard[tab]?.push(m);
    host.message({ t: 'add', tab: 'a', id: '1', topic: 'run:r', after: 3 }, post('a'));
    host.message({ t: 'add', tab: 'b', id: '1', topic: 'run:r', after: 3 }, post('b'));
    await until(() => g.opens === 1);
    g.write('live', { stream: 'stream-id-0123456789' });
    await until(() => g.changes.length === 1);
    expect(g.changes[0]).toEqual({ subscribe: [{ topic: 'run:r', after: 3 }], unsubscribe: [] });
    g.write('frame', { kind: 'subscribed', topic: 'run:r', after: 3 });
    g.write('frame', { kind: 'event', topic: 'run:r', seq: 4, event: { seq: 4 } });
    await until(() => heard['b']?.length === 2);
    expect(heard['a']).toEqual([{ t: 'frame', tab: 'a', id: '1', f: { kind: 'link', state: 'open' } }, { t: 'frame', tab: 'a', id: '1', f: { kind: 'event', seq: 4, event: { seq: 4 } } }]);
    expect(host.readers()).toBe(2);
    // a tab that closes without a word is noticed through its lock; the topic stays for the other
    await l.release(tabLock('a'));
    expect(host.readers('a')).toBe(0);
    expect(host.readers()).toBe(1);
    // the last reader of the topic leaving drops it
    host.message({ t: 'remove', tab: 'b', id: '1' }, post('b'));
    await until(() => g.changes.length === 2);
    expect(g.changes[1]).toEqual({ subscribe: [], unsubscribe: ['run:r'] });
    host.message({ t: 'add', tab: 'b', id: '2', topic: 'launch', after: 0 }, post('b'));
    host.message({ t: 'bye', tab: 'b' }, post('b'));
    host.message({ t: 'bye', tab: 'nobody' }, post('b'));
    expect(host.readers()).toBe(0);
    host.close();
  });

  it('a reader whose topic ended for good is forgotten by its tab', async () => {
    const g = new Gateway();
    const host = new Host({ fetch: g.fetch, wait: () => turn() });
    const heard: HostMsg[] = [];
    host.message({ t: 'add', tab: 'a', id: '1', topic: 'run:r', after: 0 }, (m) => heard.push(m));
    await until(() => g.opens === 1);
    g.write('live', { stream: 'stream-id-0123456789' });
    g.write('frame', { kind: 'ended', topic: 'run:r', error: { code: 'not_found', message: 'Gone.', retryable: false } });
    await until(() => heard.length === 1);
    expect(host.readers('a')).toBe(0);
    host.close();
  });

  it('waits longer each time, up to 30 s', () => {
    expect([1, 2, 3, 10].map(backoffMs)).toEqual([500, 1000, 2000, 30_000]);
  });
});

describe('a tab of the live stream (ADR-0050)', () => {
  it('asks for each reader, keeps where each is, asks again from there for a new host, and says goodbye', () => {
    const sent: TabMsg[] = [];
    const c = new TabClient('tab-1', (m) => sent.push(m));
    const got: TopicFrame[] = [];
    const off = c.subscribe('run:r', 2, (f) => got.push(f));
    c.subscribe('launch', 0, () => undefined);
    expect(sent).toEqual([
      { t: 'add', tab: 'tab-1', id: '1', topic: 'run:r', after: 2 },
      { t: 'add', tab: 'tab-1', id: '2', topic: 'launch', after: 0 },
    ]);
    c.heard({ t: 'frame', tab: 'tab-1', id: '1', f: { kind: 'event', seq: 3, event: 3 } });
    c.heard({ t: 'frame', tab: 'tab-2', id: '1', f: { kind: 'event', seq: 9, event: 9 } }); // another tab's
    c.heard({ t: 'frame', tab: 'tab-1', id: '9', f: { kind: 'event', seq: 9, event: 9 } }); // no such reader
    expect(got).toEqual([{ kind: 'event', seq: 3, event: 3 }]);
    sent.length = 0;
    c.heard({ t: 'host' });
    expect(sent).toEqual([
      { t: 'add', tab: 'tab-1', id: '1', topic: 'run:r', after: 3 },
      { t: 'add', tab: 'tab-1', id: '2', topic: 'launch', after: 0 },
    ]);
    c.heard({ t: 'frame', tab: 'tab-1', id: '2', f: { kind: 'ended', error: { code: 'not_found', message: 'No launcher.', retryable: false } } });
    expect(c.count()).toBe(1);
    sent.length = 0;
    off();
    off();
    c.bye();
    expect(sent).toEqual([{ t: 'remove', tab: 'tab-1', id: '1' }, { t: 'bye', tab: 'tab-1' }]);
  });

  it('proves what crosses between a tab and the host', () => {
    expect(tabMsg({ t: 'add', tab: 'a', id: '1', topic: 'run:r', after: 0 })).toEqual({ t: 'add', tab: 'a', id: '1', topic: 'run:r', after: 0 });
    expect(tabMsg({ t: 'add', tab: 'a', id: '1', topic: 'run:r', after: -1 })).toBeUndefined();
    expect(tabMsg('nope')).toBeUndefined();
    expect(hostMsg({ t: 'host' })).toEqual({ t: 'host' });
    expect(hostMsg({ t: 'hi', tab: 'a' })).toEqual({ t: 'hi', tab: 'a' });
    expect(tabMsg({ t: 'hello', tab: 'a' })).toEqual({ t: 'hello', tab: 'a' });
    expect(hostMsg({ t: 'frame', tab: 'a', id: '1', f: { kind: 'ended', error: { code: 'refused', message: 'No.', retryable: false } } })).toEqual({ t: 'frame', tab: 'a', id: '1', f: { kind: 'ended', error: { code: 'refused', message: 'No.', retryable: false } } });
    expect(hostMsg({ t: 'frame', tab: 'a', id: '1', f: { kind: 'ended', error: { code: 'refused', message: 'No.', retryable: false, details: { n: 1 } } } })).toMatchObject({ f: { error: { details: { n: 1 } } } });
    expect(hostMsg({ t: 'frame', tab: 'a', id: '1', f: { kind: 'event', seq: 0, event: 1 } })).toBeUndefined();
  });
});

/** A SharedWorker as a browser may give it: one that answers through a host, fails to load, stays silent, or cannot start. */
function workerOf(kind: 'answers' | 'fails to load' | 'silent' | 'cannot start', host?: () => Host): { start: NonNullable<LiveEnv['worker']>; made: () => number; fail: () => void; released: () => boolean } {
  let made = 0;
  const all: Array<{ onerror: ((e: Event) => void) | null; port: { onmessage: unknown }; closed: boolean }> = [];
  class Fake {
    onerror: ((e: Event) => void) | null = null;
    closed = false;
    readonly port: { onmessage: ((e: MessageEvent) => void) | null; start: () => void; close: () => void; postMessage: (m: unknown) => void };
    constructor() {
      if (kind === 'cannot start') throw new Error('blocked by a policy');
      made++;
      all.push(this);
      const h = kind === 'answers' ? host?.() : undefined;
      const port = {
        onmessage: null as ((e: MessageEvent) => void) | null,
        start: () => undefined,
        close: () => {
          this.closed = true;
        },
        postMessage: (m: unknown) => {
          const t = tabMsg(m);
          if (h !== undefined && t !== undefined) h.message(t, (a) => port.onmessage?.({ data: a } as MessageEvent));
        },
      };
      this.port = port;
      // as a browser does: the script's fetch fails after the constructor returned
      if (kind === 'fails to load') queueMicrotask(() => this.onerror?.(new Event('error')));
    }
  }
  return {
    start: () => new Fake() as unknown as SharedWorker,
    made: () => made,
    fail: () => all.at(-1)?.onerror?.(new Event('error')),
    // a worker the tab gave up on holds nothing of the tab's: its port is closed and nothing listens to it
    released: () => all.every((w) => w.closed && w.onerror === null && w.port.onmessage === null),
  };
}

/** A BroadcastChannel with no other tab on it, and Web Locks granted at once: this tab leads. */
class LoneChannel {
  onmessage: ((e: MessageEvent) => void) | null = null;
  postMessage(): void {}
  close(): void {}
}
const grantAll = { request: (_: string, cb: () => unknown) => Promise.resolve(cb()) } as unknown as LockManager;

function envOf(g: Gateway, over: Partial<LiveEnv>): { env: LiveEnv; states: LiveState[]; fire: () => void } {
  const timers: Array<() => void> = [];
  const states: LiveState[] = [];
  const env: LiveEnv = {
    tab: 'tab-1',
    host: (l) => new Host({ fetch: g.fetch, wait: () => turn(), ...(l !== undefined ? { locks: { request: () => Promise.resolve() } as unknown as LockManager } : {}) }),
    helloMs: HELLO_MS,
    setTimeout: (f, ms) => {
      expect(ms).toBe(HELLO_MS);
      timers.push(f);
      return timers.length;
    },
    clearTimeout: () => undefined,
    onState: (st) => states.push(st),
    ...over,
  };
  return { env, states, fire: () => { for (const f of timers.splice(0)) f(); } };
}

/** The page keeps updating: an event the Gateway sends reaches the tab's reader. */
async function updates(g: Gateway, got: TopicFrame[]): Promise<void> {
  await until(() => g.opens >= 1);
  g.write('live', { stream: 'stream-id-0123456789' });
  await until(() => g.changes.length >= 1);
  g.write('frame', { kind: 'subscribed', topic: 'run:r', after: 0 });
  g.write('frame', { kind: 'event', topic: 'run:r', seq: 1, event: { seq: 1 } });
  await until(() => got.some((f) => f.kind === 'event'));
}

describe('a tab finds a way to the live stream that answers (P6-2)', () => {
  it('a worker whose script fails to load is left: with no leader way, the tab holds its own stream and keeps updating', async () => {
    const g = new Gateway();
    const w = workerOf('fails to load');
    const { env, states } = envOf(g, { worker: w.start });
    const c = connect(env);
    const got: TopicFrame[] = [];
    c.subscribe('run:r', 0, (f) => got.push(f));
    await updates(g, got);
    expect(states.at(-1)).toEqual({ path: 'direct', skipped: ['the shared worker failed to load', 'this browser has no Web Locks or BroadcastChannel'] });
    expect(w.released()).toBe(true);
  });

  it('a worker that never answers (its script threw, or it is silent) is left after the deadline for the leader way', async () => {
    const g = new Gateway();
    const w = workerOf('silent');
    const { env, states, fire } = envOf(g, { worker: w.start, BroadcastChannel: LoneChannel as unknown as NonNullable<LiveEnv['BroadcastChannel']>, locks: grantAll });
    const c = connect(env);
    const got: TopicFrame[] = [];
    c.subscribe('run:r', 0, (f) => got.push(f));
    await turn();
    expect(states).toEqual([]);
    fire();
    await updates(g, got);
    expect(states.at(-1)).toEqual({ path: 'leader', skipped: [`the shared worker did not answer within ${String(HELLO_MS / 1000)} s`] });
    expect(g.opens).toBe(1);
    expect(w.released()).toBe(true);
  });

  it('a worker the page may not start is skipped at once; a worker that answers is used, and one that fails later hands its readers on from where they are', async () => {
    const g0 = new Gateway();
    const blocked = envOf(g0, { worker: workerOf('cannot start').start });
    connect(blocked.env).subscribe('run:r', 0, () => undefined);
    await until(() => blocked.states.length === 1);
    expect(blocked.states[0]).toEqual({ path: 'direct', skipped: ['the shared way could not start: blocked by a policy', 'this browser has no Web Locks or BroadcastChannel'] });

    const shared = new Gateway();
    const direct = new Gateway();
    const w = workerOf('answers', () => new Host({ fetch: shared.fetch, wait: () => turn() }));
    const { env, states } = envOf(direct, { worker: w.start });
    const c = connect(env);
    const got: TopicFrame[] = [];
    c.subscribe('run:r', 0, (f) => got.push(f));
    await updates(shared, got);
    expect(states.at(-1)?.path).toBe('shared');
    expect(direct.opens).toBe(0);
    // the worker dies: the reader is asked for again, after the event it already has
    w.fail();
    await until(() => direct.opens === 1);
    direct.write('live', { stream: 'stream-id-0123456789' });
    await until(() => direct.changes.length === 1);
    expect(direct.changes[0]).toEqual({ subscribe: [{ topic: 'run:r', after: 1 }], unsubscribe: [] });
    expect(states.at(-1)).toMatchObject({ path: 'direct' });
    expect(w.made()).toBe(1);
  });
});

describe('the one-stream lint rule (ADR-0050)', () => {
  const root = fileURLToPath(new URL('../../../../', import.meta.url));
  const lint = async (file: string, code: string): Promise<string[]> => {
    const [r] = await new ESLint({ cwd: root }).lintText(code, { filePath: `${root}${file}` });
    return (r?.messages ?? []).filter((m) => m.ruleId === 'flowbench/one-stream').map((m) => m.message);
  };
  it('refuses a stream of its own anywhere in the web app but its live module', async () => {
    expect(await lint('apps/web/src/runs/x.ts', "export const s = new EventSource('/x');")).toHaveLength(1);
    expect(await lint('apps/web/src/runs/x.ts', "export const h = { accept: 'text/event-stream' };")).toHaveLength(1);
    expect(await lint('apps/web/src/runs/x.ts', 'export const h = `text/event-stream`;')).toHaveLength(1);
    expect(await lint('apps/web/src/runs/x.tsx', "export const c = new BroadcastChannel('x');")).toHaveLength(1);
    expect(await lint('apps/web/src/runs/x.ts', "export const w = new SharedWorker('x');")).toHaveLength(1);
    expect(await lint('apps/web/src/live/x.ts', "export const s = new EventSource('/x');")).toHaveLength(0);
    expect(await lint('apps/web/src/runs/x.ts', 'export const fine = 1;')).toHaveLength(0);
  });
});
