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
import { TabClient } from '../../src/live/index';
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
    expect(hostMsg({ t: 'frame', tab: 'a', id: '1', f: { kind: 'ended', error: { code: 'refused', message: 'No.', retryable: false } } })).toEqual({ t: 'frame', tab: 'a', id: '1', f: { kind: 'ended', error: { code: 'refused', message: 'No.', retryable: false } } });
    expect(hostMsg({ t: 'frame', tab: 'a', id: '1', f: { kind: 'ended', error: { code: 'refused', message: 'No.', retryable: false, details: { n: 1 } } } })).toMatchObject({ f: { error: { details: { n: 1 } } } });
    expect(hostMsg({ t: 'frame', tab: 'a', id: '1', f: { kind: 'event', seq: 0, event: 1 } })).toBeUndefined();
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
