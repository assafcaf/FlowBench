/**
 * The live stream's client (ADR-0050): one link, topics subscribed from where each reader is,
 * resumed after a break, and shared by readers at different positions.
 */
import { LIVE_LIMITS, type LiveFrame, type ServiceError } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { AssistantClient } from '../src/assistant.js';
import { GatewayClient } from '../src/client.js';
import { LiveLink, LiveShare, QUEUE_LIMIT, liveFrames, type LinkFrame, type Subscribe, type TopicFrame } from '../src/live.js';

const ID = 'stream-id-0123456789';

/** A Gateway's live endpoint the test drives: each GET is a stream the test writes to. */
class FakeGateway {
  readonly changes: unknown[] = [];
  /** Answer to the next POSTs (default: 200 with the topics). */
  answers: Array<() => Response> = [];
  opens = 0;
  /** Refuse the next GETs with this status. */
  refuseOpen = 0;
  private ctl: ReadableStreamDefaultController<Uint8Array> | undefined;
  private readonly waiting: Array<() => void> = [];

  readonly fetch = (url: string, init: RequestInit): Promise<Response> => {
    if (init.method === 'POST') {
      this.changes.push(JSON.parse(typeof init.body === 'string' ? init.body : '{}'));
      this.signal();
      const a = this.answers.shift();
      return Promise.resolve(a ? a() : new Response(JSON.stringify({ topics: [] }), { status: 200 }));
    }
    this.opens++;
    if (this.refuseOpen > 0) {
      this.refuseOpen--;
      return Promise.resolve(new Response('{"code":"refused","message":"Too many.","retryable":false}', { status: 429 }));
    }
    expect(url).toBe('http://g/v1/live');
    const body = new ReadableStream<Uint8Array>({
      start: (c) => {
        this.ctl = c;
      },
    });
    init.signal?.addEventListener('abort', () => {
      try {
        this.ctl?.error(new Error('aborted'));
      } catch {
        // already closed
      }
    });
    this.signal();
    return Promise.resolve(new Response(body, { status: 200 }));
  };

  write(text: string): void {
    this.ctl?.enqueue(new TextEncoder().encode(text));
  }

  hello(id = ID): void {
    this.write(`event: live\ndata: ${JSON.stringify({ stream: id })}\n\n`);
  }

  frame(f: LiveFrame): void {
    this.write(`event: frame\ndata: ${JSON.stringify(f)}\n\n`);
  }

  /** Breaks the stream. */
  cut(): void {
    this.ctl?.error(new Error('reset'));
  }

  end(): void {
    this.ctl?.close();
  }

  /** Waits until `done` holds, a turn at a time (R8: on what the code does). */
  async until(done: () => boolean): Promise<void> {
    for (let i = 0; i < 5000 && !done(); i++) await new Promise<void>((r) => setImmediate(r));
    if (!done()) throw new Error(`never: changes ${JSON.stringify(this.changes)}`);
  }

  private signal(): void {
    for (const w of this.waiting.splice(0)) w();
  }
}

function linked(g: FakeGateway): { link: LiveLink; heard: LinkFrame[]; stop: AbortController; waits: number[] } {
  const heard: LinkFrame[] = [];
  const waits: number[] = [];
  const link = new LiveLink({ url: 'http://g', client: 'web', session: () => 's1', fetch: g.fetch, wait: (n) => { waits.push(n); return Promise.resolve(); } }, (f) => heard.push(f));
  const stop = new AbortController();
  void link.run(stop.signal);
  return { link, heard, stop, waits };
}

const ev = (topic: string, seq: number): LiveFrame => ({ kind: 'event', topic, seq, event: { seq } });
const seqs = (heard: LinkFrame[], topic: string): number[] => heard.flatMap((f) => (f.kind === 'event' && f.topic === topic ? [f.seq] : []));

describe('LiveLink (LV1–LV5)', () => {
  it('LV1: opens one stream, subscribes to every topic it wants in one request, and passes each topic\'s events on in order', async () => {
    const g = new FakeGateway();
    const { link, heard, stop } = linked(g);
    link.want('run:a', 2);
    link.want('run:b', 0);
    link.want('run:b', 5); // later than it carries: nothing changes
    await g.until(() => g.opens === 1);
    g.hello();
    await g.until(() => g.changes.length === 1);
    expect(g.changes[0]).toEqual({ subscribe: [{ topic: 'run:a', after: 2 }, { topic: 'run:b', after: 0 }], unsubscribe: [] });
    g.frame(ev('run:a', 3)); // before its subscribed: not this subscription's
    g.frame({ kind: 'subscribed', topic: 'run:a', after: 2 });
    g.frame(ev('run:a', 3));
    g.frame(ev('run:a', 4));
    g.frame({ kind: 'live', topic: 'run:a', event: 'x' });
    g.frame(ev('run:zzz', 1)); // a topic nobody wants
    await g.until(() => heard.length >= 5);
    expect(heard).toEqual([{ kind: 'link', state: 'open' }, { kind: 'subscribed', topic: 'run:a', after: 2 }, ev('run:a', 3), ev('run:a', 4), { kind: 'live', topic: 'run:a', event: 'x' }]);
    expect(link.carried()).toEqual(['run:a', 'run:b']);
    link.drop('run:a');
    link.drop('run:nothing');
    await g.until(() => g.changes.length === 2);
    expect(g.changes[1]).toEqual({ subscribe: [], unsubscribe: ['run:a'] });
    stop.abort();
  });

  it('LV2: a gap or a repeat starts the topic again from the last event it passed on', async () => {
    const g = new FakeGateway();
    const { link, heard, stop, waits } = linked(g);
    link.want('run:a', 0);
    await g.until(() => g.opens === 1);
    g.hello();
    await g.until(() => g.changes.length === 1);
    g.frame({ kind: 'subscribed', topic: 'run:a', after: 0 });
    g.frame(ev('run:a', 1));
    g.frame(ev('run:a', 3));
    await g.until(() => g.changes.length === 2);
    expect(g.changes[1]).toEqual({ subscribe: [{ topic: 'run:a', after: 1 }], unsubscribe: [] });
    expect(waits).toEqual([1]);
    g.frame(ev('run:a', 4)); // still the old subscription: dropped
    g.frame({ kind: 'subscribed', topic: 'run:a', after: 1 });
    g.frame(ev('run:a', 2));
    await g.until(() => seqs(heard, 'run:a').length === 2);
    expect(seqs(heard, 'run:a')).toEqual([1, 2]);
    stop.abort();
  });

  it('LV3: after a break it opens a new stream and subscribes to every topic again from what each holds', async () => {
    const g = new FakeGateway();
    const { link, heard, stop, waits } = linked(g);
    link.want('run:a', 0);
    await g.until(() => g.opens === 1);
    g.hello();
    await g.until(() => g.changes.length === 1);
    g.frame({ kind: 'subscribed', topic: 'run:a', after: 0 });
    g.frame(ev('run:a', 1));
    await g.until(() => seqs(heard, 'run:a').length === 1);
    g.cut();
    await g.until(() => g.opens === 2);
    expect(heard.at(-1)).toEqual({ kind: 'link', state: 'lost' });
    // a change while it is down waits for the hello
    link.want('run:b', 7);
    g.hello('stream-id-second-one');
    await g.until(() => g.changes.length === 2);
    expect(g.changes[1]).toEqual({ subscribe: [{ topic: 'run:a', after: 1 }, { topic: 'run:b', after: 7 }], unsubscribe: [] });
    // a stream that ends, one refused, and one that sends what is not the contract are all breaks
    g.end();
    await g.until(() => g.opens === 3);
    g.write('event: live\ndata: {"stream":"x"}\n\n');
    await g.until(() => g.opens === 4);
    g.write('event: live\ndata: not json\n\n');
    await g.until(() => g.opens === 5);
    g.hello();
    // ADR-0055: a kind of frame a newer Gateway added is skipped, the stream goes on
    g.write('event: frame\ndata: {"kind":"nope","topic":"run:a"}\n\n');
    g.frame({ kind: 'subscribed', topic: 'run:a', after: 1 });
    g.frame(ev('run:a', 2));
    await g.until(() => seqs(heard, 'run:a').includes(2));
    expect(g.opens).toBe(5);
    // a frame of a known kind that breaks its shape is a break
    g.write('event: frame\ndata: {"kind":"event","topic":"run:a"}\n\n');
    await g.until(() => g.opens === 6);
    g.refuseOpen = 1;
    g.end();
    await g.until(() => g.opens === 8);
    expect(waits.length).toBeGreaterThanOrEqual(5);
    stop.abort();
  });

  it('LV4: a topic its source ended retryably is subscribed again; one ended for good is dropped and its end passed on', async () => {
    const g = new FakeGateway();
    const { link, heard, stop } = linked(g);
    link.want('run:a', 0);
    link.want('run:b', 0);
    await g.until(() => g.opens === 1);
    g.hello();
    await g.until(() => g.changes.length === 1);
    g.frame({ kind: 'subscribed', topic: 'run:a', after: 0 });
    g.frame({ kind: 'ended', topic: 'run:a', error: { code: 'unavailable', message: 'The engine closed it.', retryable: true } });
    g.frame({ kind: 'ended', topic: 'run:b', error: { code: 'not_found', message: 'No such run.', retryable: false } });
    await g.until(() => g.changes.length === 2);
    expect(g.changes[1]).toEqual({ subscribe: [{ topic: 'run:a', after: 0 }], unsubscribe: [] });
    expect(heard.flatMap((f) => (f.kind === 'ended' ? [[f.topic, f.error.retryable]] : []))).toEqual([['run:a', true], ['run:b', false]]);
    expect(link.carried()).toEqual(['run:a']);
    stop.abort();
  });

  it('LV5: a change the Gateway refuses ends its topics; one it may take later is tried again; a gone stream waits for the new one', async () => {
    const g = new FakeGateway();
    const { link, heard, stop } = linked(g);
    await g.until(() => g.opens === 1);
    g.hello();
    await g.until(() => heard.length === 1);
    g.answers.push(() => new Response('{"code":"refused","message":"Too many topics.","retryable":false}', { status: 403 }));
    link.want('run:a', 0);
    await g.until(() => heard.some((f) => f.kind === 'ended'));
    expect(heard.at(-1)).toEqual({ kind: 'ended', topic: 'run:a', error: { code: 'refused', message: 'Too many topics.', retryable: false } });
    expect(link.carried()).toEqual([]);
    g.answers.push(() => new Response('not json', { status: 502 }));
    g.answers.push(() => new Response('{"weird":true}', { status: 200 }));
    link.want('run:b', 0);
    // a 502 and an answer outside the contract are both tried again, until one is taken
    await g.until(() => g.changes.length === 4);
    expect(g.changes.slice(1)).toEqual(Array.from({ length: 3 }, () => ({ subscribe: [{ topic: 'run:b', after: 0 }], unsubscribe: [] })));
    g.answers.push(() => new Response('{"code":"not_found","message":"Gone.","retryable":false}', { status: 404 }));
    link.want('run:c', 0);
    await g.until(() => g.changes.length === 5);
    expect(link.carried()).toEqual(['run:b', 'run:c']);
    stop.abort();
  });

  it('LV5: a change that cannot reach the Gateway waits for the link to open again', async () => {
    const g = new FakeGateway();
    let down = false;
    const heard: LinkFrame[] = [];
    const link = new LiveLink({ url: 'http://g', client: 'web', fetch: (url, init) => (down && init.method === 'POST' ? Promise.reject(new Error('offline')) : g.fetch(url, init)), wait: () => Promise.resolve() }, (f) => heard.push(f));
    const stop = new AbortController();
    void link.run(stop.signal);
    await g.until(() => g.opens === 1);
    g.hello();
    await g.until(() => heard.length === 1);
    down = true;
    link.want('run:a', 0);
    await g.until(() => link.carried().length === 1);
    expect(link.carried()).toEqual(['run:a']);
    stop.abort();
  });
});

/** A link stand-in that records what the share asks of it. */
function share(): { s: LiveShare; asked: string[] } {
  const asked: string[] = [];
  return { s: new LiveShare({ want: (t, a) => asked.push(`want ${t} ${String(a)}`), drop: (t) => asked.push(`drop ${t}`) }), asked };
}

describe('LiveShare (LV6)', () => {
  it('gives each reader every event after its own position once, in order; a reader behind asks the link to start again', () => {
    const { s, asked } = share();
    const a: TopicFrame[] = [];
    const b: TopicFrame[] = [];
    s.add('a', 'run:r', 2, (f) => a.push(f));
    s.frame({ kind: 'subscribed', topic: 'run:r', after: 2 });
    s.frame(ev('run:r', 3));
    s.add('b', 'run:r', 0, (f) => b.push(f));
    s.frame(ev('run:r', 4)); // b waits for the replay it asked for
    s.frame({ kind: 'subscribed', topic: 'run:r', after: 0 });
    for (const n of [1, 2, 3, 4, 5]) s.frame(ev('run:r', n));
    s.frame({ kind: 'live', topic: 'run:r', event: 'w' });
    s.frame(ev('run:other', 1));
    const evs = (x: TopicFrame[]): number[] => x.flatMap((f) => (f.kind === 'event' ? [f.seq] : []));
    expect(evs(a)).toEqual([3, 4, 5]);
    expect(evs(b)).toEqual([1, 2, 3, 4, 5]);
    expect(asked).toEqual(['want run:r 2', 'want run:r 0']);
    expect(s.count('run:r')).toBe(2);
    expect(b.filter((f) => f.kind === 'link' || f.kind === 'live')).toEqual([{ kind: 'link', state: 'open' }, { kind: 'live', event: 'w' }]);
    s.frame({ kind: 'link', state: 'lost' });
    s.frame({ kind: 'link', state: 'open' });
    s.frame({ kind: 'ended', topic: 'run:r', error: { code: 'unavailable', message: 'Again.', retryable: true } });
    expect(a.slice(-2)).toEqual([{ kind: 'link', state: 'lost' }, { kind: 'link', state: 'lost' }]);
    s.remove('a');
    s.remove('a');
    expect(asked.at(-1)).toBe('want run:r 0');
    s.remove('b');
    expect(asked.at(-1)).toBe('drop run:r');
    expect(s.count()).toBe(0);
  });

  it('a topic ended for good ends each of its readers, and removes them', () => {
    const { s } = share();
    const a: TopicFrame[] = [];
    s.add('a', 'run:r', 0, (f) => a.push(f));
    s.add('a', 'run:r', 0, (f) => a.push(f)); // the same id again replaces it
    s.frame({ kind: 'ended', topic: 'run:r', error: { code: 'not_found', message: 'Gone.', retryable: false, details: { x: 1 } } });
    expect(a).toEqual([{ kind: 'ended', error: { code: 'not_found', message: 'Gone.', retryable: false, details: { x: 1 } } }]);
    expect(s.count()).toBe(0);
  });
});

/** A subscription the test feeds by hand. */
function hand(): { sub: Subscribe; feed: (f: TopicFrame) => void; subs: Array<[string, number]>; unsubs: () => number } {
  let on: ((f: TopicFrame) => void) | undefined;
  const subs: Array<[string, number]> = [];
  let unsubs = 0;
  return {
    sub: (topic, after, f) => {
      subs.push([topic, after]);
      on = f;
      return () => {
        unsubs++;
      };
    },
    feed: (f) => on?.(f),
    subs,
    unsubs: () => unsubs,
  };
}

describe('liveFrames (LV7)', () => {
  it('reads a subscription as an iterator until the topic ends or the signal does, and unsubscribes', async () => {
    const h = hand();
    const stop = new AbortController();
    const it = liveFrames(h.sub, 'run:r', 0, stop.signal);
    const first = it.next();
    h.feed({ kind: 'event', seq: 1, event: 1 });
    expect(await first).toEqual({ done: false, value: { kind: 'event', seq: 1, event: 1 } });
    h.feed({ kind: 'ended', error: { code: 'not_found', message: 'Gone.', retryable: false } });
    expect(await it.next()).toEqual({ done: true, value: { code: 'not_found', message: 'Gone.', retryable: false } });
    expect(h.unsubs()).toBe(1);
    const it2 = liveFrames(h.sub, 'run:r', 0, stop.signal);
    const pending = it2.next();
    stop.abort();
    expect(await pending).toEqual({ done: true, value: undefined });
  });

  it('a reader that falls more than QUEUE_LIMIT frames behind starts again from the last event it took', async () => {
    const h = hand();
    const stop = new AbortController();
    const it = liveFrames(h.sub, 'run:r', 0, stop.signal);
    const first = it.next();
    h.feed({ kind: 'event', seq: 1, event: 1 });
    await first;
    for (let n = 2; n <= QUEUE_LIMIT + 2; n++) h.feed({ kind: 'event', seq: n, event: n });
    expect(h.subs).toEqual([['run:r', 0], ['run:r', 1]]);
    h.feed({ kind: 'event', seq: 2, event: 2 });
    expect(await it.next()).toEqual({ done: false, value: { kind: 'event', seq: 2, event: 2 } });
    stop.abort();
    await it.next();
  });
});

describe('the clients on the live stream (LV8)', () => {
  const AT = '2026-12-02T10:00:00.000Z';
  it('GatewayClient.stream reads its run\'s topic, proves each event, and passes the link\'s state on', async () => {
    const h = hand();
    const c = new GatewayClient({ url: 'http://g', client: 'web', live: h.sub, fetch: () => Promise.reject(new Error('no request expected')) });
    const links: string[] = [];
    const stop = new AbortController();
    const it = c.stream('run-1', 0, stop.signal, (s) => links.push(s));
    const first = it.next();
    h.feed({ kind: 'link', state: 'open' });
    h.feed({ kind: 'live', event: 'ignored' });
    h.feed({ kind: 'event', seq: 1, event: { type: 'Stopped', seq: 1, at: AT } });
    expect(await first).toEqual({ done: false, value: { type: 'Stopped', seq: 1, at: AT } });
    expect(h.subs).toEqual([['run:run-1', 0]]);
    expect(links).toEqual(['open']);
    h.feed({ kind: 'event', seq: 3, event: { type: 'Stopped', seq: 3, at: AT } });
    expect(await it.next()).toMatchObject({ done: true, value: { ok: false, error: { message: expect.stringContaining('event 3 after 1') as unknown } } });
    const it2 = c.stream('run-1', 0, stop.signal);
    const bad = it2.next();
    h.feed({ kind: 'event', seq: 1, event: { nope: 1 } });
    expect(await bad).toMatchObject({ done: true, value: { ok: false } });
    const it3 = c.stream('run-1', 0, stop.signal);
    const gone = it3.next();
    const error: ServiceError = { code: 'not_found', message: 'No such run.', retryable: false };
    h.feed({ kind: 'ended', error });
    expect(await gone).toEqual({ done: true, value: { ok: false, error } });
    const it4 = c.stream('run-1', 0, stop.signal);
    const ends = it4.next();
    stop.abort();
    expect(await ends).toEqual({ done: true, value: { ok: true, value: null } });
  });

  it('AssistantClient.stream reads its conversation\'s topic: stored events by seq, and live words', async () => {
    const h = hand();
    const c = new AssistantClient({ url: 'http://g', client: 'web', live: h.sub, fetch: () => Promise.reject(new Error('no request expected')) });
    const stop = new AbortController();
    const it = c.stream('c1', 0, stop.signal);
    const head = { at: AT, conversation: 'c1', turn: 't1' };
    const one = it.next();
    h.feed({ kind: 'link', state: 'open' });
    h.feed({ kind: 'live', event: { conversation: 'c1', turn: 't1', text: 'Hi', thought: false } });
    expect(await one).toEqual({ done: false, value: { kind: 'delta', delta: { conversation: 'c1', turn: 't1', text: 'Hi', thought: false } } });
    h.feed({ kind: 'event', seq: 1, event: { ...head, seq: 1, type: 'mode', mode: 'ask' } });
    expect(await it.next()).toMatchObject({ done: false, value: { kind: 'event', event: { seq: 1 } } });
    expect(h.subs).toEqual([['assistant:c1', 0]]);
    h.feed({ kind: 'event', seq: 2, event: { ...head, seq: 3, type: 'mode', mode: 'ask' } });
    expect(await it.next()).toMatchObject({ done: true, value: { ok: false } });
    for (const bad of [{ kind: 'live', event: { x: 1 } }, { kind: 'event', seq: 1, event: { x: 1 } }] as TopicFrame[]) {
      const i = c.stream('c1', 0, stop.signal);
      const n = i.next();
      h.feed(bad);
      expect(await n).toMatchObject({ done: true, value: { ok: false } });
    }
    const gone = c.stream('c1', 0, stop.signal);
    const g1 = gone.next();
    h.feed({ kind: 'ended', error: { code: 'not_found', message: 'Gone.', retryable: false } });
    expect(await g1).toMatchObject({ done: true, value: { ok: false, error: { code: 'not_found' } } });
    const last = c.stream('c1', 0, stop.signal);
    const l1 = last.next();
    stop.abort();
    expect(await l1).toEqual({ done: true, value: { ok: true, value: null } });
  });

  it('the contract bounds what one link may carry', () => {
    expect(LIVE_LIMITS.topicsPerStream).toBeGreaterThanOrEqual(20);
  });
});
