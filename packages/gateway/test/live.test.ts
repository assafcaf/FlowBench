/**
 * GW17 (ADR-0050): one live stream per client, split by topic. Topics start with `subscribed`,
 * stored events come numbered with no gap from the subscription's `after`, a topic subscribed
 * again starts over from its new `after`, and a topic ends with `ended`, retryable or not.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { CONTRACT_HEADER, GATEWAY_CONTRACT, LIVE_LIMITS, REGISTRY_TOPIC, fail, ok, type RegistryEvent, type RequestEnvelope, type Result, LIVE_PATH, LiveFrame, LiveHello, SseParser, assistantTopic, runTopic, type SseEvent } from '@flowbench/contracts';
import { checkLaunchGrant, urlOf } from '@flowbench/service-node';
import { afterEach, describe, expect, it } from 'vitest';
import { LiveHub, mapEvent } from '../src/live.js';
import { TableRegistry, newKey, reported, settled, startOf, world, type World } from './support.js';

const worlds: World[] = [];
const servers: Server[] = [];
afterEach(async () => {
  for (const w of worlds.splice(0)) await w.close();
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise<void>((r) => {
      s.close(() => {
        r();
      });
    });
  }
});

/** A live stream as a client reads it: its id, and every frame so far. */
class Live {
  readonly frames: LiveFrame[] = [];
  id = '';
  ended = false;
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private readonly parser = new SseParser();
  private readonly text = new TextDecoder();

  private constructor(
    private readonly w: World,
    private readonly session: string,
    body: ReadableStream<Uint8Array>,
    readonly ctl: AbortController,
  ) {
    this.reader = body.getReader();
  }

  static async open(w: World, session: string): Promise<Live> {
    const ctl = new AbortController();
    const r = await fetch(`${w.gw.url}${LIVE_PATH}`, { headers: { [CONTRACT_HEADER]: GATEWAY_CONTRACT, authorization: `Bearer ${session}` }, signal: ctl.signal });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    if (r.body === null) throw new Error('no body');
    const live = new Live(w, session, r.body, ctl);
    await live.until(() => live.id !== '');
    return live;
  }

  /** Reads until `done` holds; fails when the stream ends first. */
  async until(done: () => boolean): Promise<void> {
    while (!done()) {
      const c = await this.reader.read();
      if (c.done) {
        this.ended = true;
        if (done()) return;
        throw new Error(`the stream ended first; frames: ${JSON.stringify(this.frames.slice(-5))}`);
      }
      for (const ev of this.parser.push(this.text.decode(c.value, { stream: true }))) this.take(ev);
    }
  }

  /** Reads until the stream ends. */
  async end(): Promise<void> {
    for (;;) {
      const c = await this.reader.read().catch(() => ({ done: true as const, value: undefined }));
      if (c.done) {
        this.ended = true;
        return;
      }
      for (const ev of this.parser.push(this.text.decode(c.value, { stream: true }))) this.take(ev);
    }
  }

  change(body: unknown, id = this.id, session = this.session): Promise<{ status: number; body: unknown }> {
    return this.w.call(`${LIVE_PATH}/${id}`, { method: 'POST', session, body });
  }

  of(topic: string): LiveFrame[] {
    return this.frames.filter((f) => f.topic === topic);
  }

  seqs(topic: string): number[] {
    return this.of(topic).flatMap((f) => (f.kind === 'event' ? [f.seq] : []));
  }

  private take(ev: SseEvent): void {
    if (ev.type === 'live') {
      this.id = LiveHello.parse(JSON.parse(ev.data)).stream;
      return;
    }
    expect(ev.type).toBe('frame');
    this.frames.push(LiveFrame.parse(JSON.parse(ev.data)));
  }
}

async function started(w: World, session: string): Promise<{ runId: string; total: number }> {
  const runId = ((await w.call('/v1/runs', { method: 'POST', session, key: newKey(), body: startOf(w.base) })).body as { runId: string }).runId;
  await settled(w, runId);
  return { runId, total: w.engine.host.get(runId)?.state.seq ?? 0 };
}

describe('the live stream (GW17)', () => {
  it('carries several runs on one stream, each from its own seq, numbered with no gap', async () => {
    const w = await world();
    worlds.push(w);
    const s = await w.signIn('assaf');
    const a = await started(w, s);
    const b = await started(w, s);
    const live = await Live.open(w, s);
    const ta = runTopic(a.runId);
    const tb = runTopic(b.runId);
    expect(await live.change({ subscribe: [{ topic: ta, after: 2 }, { topic: tb, after: 0 }] })).toEqual({ status: 200, body: { topics: [ta, tb] } });
    await live.until(() => live.seqs(ta).at(-1) === a.total && live.seqs(tb).at(-1) === b.total);
    expect(live.of(ta)[0]).toEqual({ kind: 'subscribed', topic: ta, after: 2 });
    expect(live.seqs(ta)).toEqual(Array.from({ length: a.total - 2 }, (_, i) => i + 3));
    expect(live.seqs(tb)).toEqual(Array.from({ length: b.total }, (_, i) => i + 1));
    // the event is the engine's own, proven
    const first = live.of(tb)[1];
    expect(first).toMatchObject({ kind: 'event', seq: 1, event: { seq: 1, type: 'RunStarted' } });
    live.ctl.abort();
  });

  it('subscribing again starts the topic over from the new seq; unsubscribing stops it; both are harmless repeated', async () => {
    const w = await world();
    worlds.push(w);
    const s = await w.signIn('assaf');
    const a = await started(w, s);
    const live = await Live.open(w, s);
    const t = runTopic(a.runId);
    await live.change({ subscribe: [{ topic: t, after: a.total - 1 }] });
    await live.until(() => live.seqs(t).length === 1);
    await live.change({ subscribe: [{ topic: t, after: 0 }] });
    await live.until(() => live.seqs(t).length === 1 + a.total);
    const kinds = live.of(t).map((f) => (f.kind === 'event' ? f.seq : f.kind === 'subscribed' ? `from ${String(f.after)}` : f.kind));
    expect(kinds).toEqual([`from ${String(a.total - 1)}`, a.total, 'from 0', ...Array.from({ length: a.total }, (_, i) => i + 1)]);
    expect(await live.change({ unsubscribe: [t] })).toEqual({ status: 200, body: { topics: [] } });
    expect(await live.change({ unsubscribe: [t] })).toEqual({ status: 200, body: { topics: [] } });
    live.ctl.abort();
  });

  it('a run that is not the person\'s ends its topic, not retryable; the stream goes on', async () => {
    const w = await world();
    worlds.push(w);
    const s = await w.signIn('assaf');
    const d = await w.signIn('dana');
    const a = await started(w, s);
    const live = await Live.open(w, d);
    const t = runTopic(a.runId);
    await live.change({ subscribe: [{ topic: t, after: 0 }] });
    await live.until(() => live.of(t).some((f) => f.kind === 'ended'));
    expect(live.of(t).at(-1)).toMatchObject({ kind: 'ended', error: { code: 'not_found', retryable: false } });
    expect(await live.change({ unsubscribe: [t] })).toEqual({ status: 200, body: { topics: [] } });
    live.ctl.abort();
  });

  it('a stream is its person\'s: another person, an unknown id or a malformed change is refused', async () => {
    const w = await world();
    worlds.push(w);
    const s = await w.signIn('assaf');
    const d = await w.signIn('dana');
    const live = await Live.open(w, s);
    expect(await live.change({ subscribe: [{ topic: 'launch', after: 0 }] }, live.id, d)).toMatchObject({ status: 404, body: { code: 'not_found' } });
    expect(await live.change({ subscribe: [{ topic: 'launch', after: 0 }] }, 'x'.repeat(22))).toMatchObject({ status: 404 });
    expect(await live.change({ subscribe: [{ topic: 'launch', after: 0 }] }, 'bad id')).toMatchObject({ status: 400, body: { code: 'invalid' } });
    expect(await live.change({ subscribe: [{ topic: 'nope', after: 0 }] })).toMatchObject({ status: 400, body: { code: 'invalid' } });
    expect(await live.change({})).toMatchObject({ status: 400 });
    expect((await w.call(LIVE_PATH, { method: 'POST', session: s })).status).toBe(405);
    expect((await w.call(`${LIVE_PATH}/${live.id}`, { session: s })).status).toBe(405);
    expect((await w.call(LIVE_PATH)).status).toBe(401);
    live.ctl.abort();
  });

  it('without an Assistant or a launcher, those topics end at once, saying so', async () => {
    const w = await world();
    worlds.push(w);
    const s = await w.signIn('assaf');
    const live = await Live.open(w, s);
    const c = assistantTopic('c1');
    await live.change({ subscribe: [{ topic: c, after: 0 }, { topic: 'launch', after: 0 }] });
    await live.until(() => live.of(c).length === 2 && live.of('launch').length === 2);
    expect(live.of(c)[1]).toMatchObject({ kind: 'ended', error: { code: 'not_found', message: 'This Gateway has no Assistant.' } });
    expect(live.of('launch')[1]).toMatchObject({ kind: 'ended', error: { code: 'not_found', message: expect.stringContaining('no launcher') as unknown } });
    live.ctl.abort();
  });

  it('bounds streams per person and topics per stream (R5)', async () => {
    const w = await world();
    worlds.push(w);
    const s = await w.signIn('assaf');
    const open: Live[] = [];
    for (let i = 0; i < LIVE_LIMITS.streamsPerPerson; i++) open.push(await Live.open(w, s));
    const over = await fetch(`${w.gw.url}${LIVE_PATH}`, { headers: { [CONTRACT_HEADER]: GATEWAY_CONTRACT, authorization: `Bearer ${s}` } });
    expect(over.status).toBe(429);
    expect(await over.json()).toMatchObject({ code: 'refused', message: expect.stringContaining('close some FlowBench tabs or windows') as unknown });
    // another person still gets one
    const d = await Live.open(w, await w.signIn('dana'));
    const first = open[0];
    if (first === undefined) throw new Error('no stream');
    // a closed stream frees its place
    first.ctl.abort();
    await first.end();
    // the Gateway hears the close when its socket does: ask until it has (bounded, R5)
    let status = 0;
    for (let i = 0; i < 1000 && status !== 200; i++) {
      const again = await fetch(`${w.gw.url}${LIVE_PATH}`, { headers: { [CONTRACT_HEADER]: GATEWAY_CONTRACT, authorization: `Bearer ${s}` } });
      status = again.status;
      await again.body?.cancel();
    }
    expect(status).toBe(200);
    for (const l of [...open, d]) l.ctl.abort();
  });

  it('ends every live stream when it shuts down', async () => {
    const w = await world({ hold: true });
    const s = await w.signIn('assaf');
    const runId = ((await w.call('/v1/runs', { method: 'POST', session: s, key: newKey(), body: startOf(w.base) })).body as { runId: string }).runId;
    const live = await Live.open(w, s);
    const t = runTopic(runId);
    await live.change({ subscribe: [{ topic: t, after: 0 }] });
    await live.until(() => live.seqs(t).length > 0);
    await w.gw.close();
    await live.end();
    expect(live.ended).toBe(true);
    await w.engine.close();
  });
});

/** A response the hub writes to, read back as frames; `until` waits on what was written (R8). */
function sink(): { as: ServerResponse; text: () => string; frames: () => LiveFrame[]; until: (done: () => boolean) => Promise<void>; close: () => void } {
  let written = '';
  const waiting: Array<() => void> = [];
  const closers: Array<() => void> = [];
  const res = {
    writableEnded: false,
    destroyed: false,
    writableLength: 0,
    writeHead: () => res,
    write: (t: string) => {
      written += t;
      for (const w of waiting.splice(0)) w();
      return true;
    },
    end: () => {
      res.writableEnded = true;
    },
    on: (what: string, f: () => void) => {
      if (what === 'close') closers.push(f);
    },
  };
  const frames = (): LiveFrame[] => {
    const p = new SseParser();
    return p.push(written).flatMap((e) => (e.type === 'frame' ? [LiveFrame.parse(JSON.parse(e.data))] : []));
  };
  return {
    as: res as unknown as ServerResponse,
    text: () => written,
    frames,
    async until(done) {
      // bounded (R5): each turn waits for the next write, or for the queued work to run
      for (let i = 0; i < 10_000 && !done(); i++) await new Promise<void>((r) => { waiting.push(r); setImmediate(r); });
      if (!done()) throw new Error(`never came: ${written.slice(-400)}`);
    },
    close: () => {
      res.destroyed = true;
      for (const f of closers) f();
    },
  };
}

/** A source for one topic, answering as the test says. */
async function source(answer: (res: ServerResponse, req: IncomingMessage) => void): Promise<string> {
  const s = createServer((req, res) => {
    answer(res, req);
  });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return urlOf(s.address());
}

describe('the live hub and its sources (GW17)', () => {
  it('an Assistant topic carries stored events numbered with no gap and live words; a broken source ends it retryable', async () => {
    const url = await source((res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const head = { at: '2026-12-02T10:00:00.000Z', conversation: 'c1', turn: 't1' };
      res.write(`event: assistant\ndata: ${JSON.stringify({ ...head, seq: 1, type: 'mode', mode: 'ask' })}\n\n`);
      res.write(`event: delta\ndata: ${JSON.stringify({ conversation: 'c1', turn: 't1', text: 'Hel', thought: false })}\n\n`);
      res.write(`event: other\ndata: {}\n\n`);
      res.end(`event: assistant\ndata: ${JSON.stringify({ ...head, seq: 3, type: 'mode', mode: 'ask' })}\n\n`);
    });
    const w = await world({ gateway: { assistant: { url, tokenFile: '/unused' } }, assistantToken: 'token-of-thirty-two-characters-xx' });
    worlds.push(w);
    const s = await w.signIn('assaf');
    const live = await Live.open(w, s);
    const t = assistantTopic('c1');
    await live.change({ subscribe: [{ topic: t, after: 0 }] });
    await live.until(() => live.of(t).some((f) => f.kind === 'ended'));
    expect(live.of(t).map((f) => f.kind)).toEqual(['subscribed', 'event', 'live', 'ended']);
    expect(live.of(t).at(-1)).toMatchObject({ error: { code: 'unavailable', retryable: true, message: expect.stringContaining('event 3 came after 1') as unknown } });
    expect(reported.splice(0).map((r) => r.what)).toContain(`The source of ${t} broke its contract`);
    live.ctl.abort();
  });

  it('an Assistant that refuses passes its refusal on; one that does not answer is unavailable', async () => {
    const url = await source((res) => {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{"code":"not_found","message":"No such conversation.","retryable":false}');
    });
    const w = await world({ gateway: { assistant: { url, tokenFile: '/unused' } }, assistantToken: 'token-of-thirty-two-characters-xx' });
    worlds.push(w);
    const s = await w.signIn('assaf');
    const live = await Live.open(w, s);
    await live.change({ subscribe: [{ topic: assistantTopic('c1'), after: 0 }] });
    await live.until(() => live.frames.length === 2);
    expect(live.frames[1]).toEqual({ kind: 'ended', topic: assistantTopic('c1'), error: { code: 'not_found', message: 'No such conversation.', retryable: false } });
    live.ctl.abort();
  });

  it('a launch topic passes the launcher\'s events on as they are, opened with a grant for the person', async () => {
    let grant = '';
    let path = '';
    const url = await source((res, req) => {
      const g = req.headers['flowbench-launch-grant'];
      grant = typeof g === 'string' ? g : '';
      path = req.url ?? '';
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(': connected\n\ndata: {"type":"launch","token":"t1"}\n\n');
    });
    const w = await world({ gateway: { launcher: { url: `${url}/fb`, keyFile: '/unused' } }, launcherKey: 'the-launch-key-of-thirty-two-characters!' });
    worlds.push(w);
    const s = await w.signIn('assaf');
    const live = await Live.open(w, s);
    await live.change({ subscribe: [{ topic: 'launch', after: 0 }] });
    await live.until(() => live.frames.length === 3);
    expect(live.frames.map((f) => f.kind)).toEqual(['subscribed', 'live', 'ended']);
    expect(live.frames[1]).toEqual({ kind: 'live', topic: 'launch', event: { type: 'launch', token: 't1' } });
    expect(path).toBe('/fb/runs/stream');
    expect(checkLaunchGrant('the-launch-key-of-thirty-two-characters!', grant, { method: 'GET', path: '/runs/stream' }, w.clock.t)).toEqual({ ok: true, person: 'assaf' });
    live.ctl.abort();
  });

  it('a slow client is cut once its backlog passes the bound; it reconnects and resumes', () => {
    const writes: string[] = [];
    const listeners: Array<() => void> = [];
    const res = {
      writableEnded: false,
      destroyed: false,
      writableLength: 0,
      writeHead: () => res,
      write: (t: string) => {
        writes.push(t);
        res.writableLength += t.length;
        return true;
      },
      end: () => {
        res.writableEnded = true;
      },
      on: (_: string, f: () => void) => {
        listeners.push(f);
      },
    };
    const hub = new LiveHub({ run: () => new Promise(() => undefined) }, () => undefined, 1_000_000);
    const id = hub.open('assaf', res as unknown as ServerResponse);
    if (!id.ok) throw new Error('not opened');
    res.writableLength = LIVE_LIMITS.backlogBytes;
    expect(hub.change('assaf', id.value, { subscribe: [{ topic: runTopic('r1'), after: 0 }], unsubscribe: [] })).toMatchObject({ ok: false, error: { code: 'not_found', message: expect.stringContaining('fell too far behind') as unknown } });
    expect(res.writableEnded).toBe(true);
    expect(hub.count('assaf')).toBe(0);
    hub.close();
  });

  it('a stream carries at most topicsPerStream topics; swapping one for another fits (R5)', () => {
    const res = { writableEnded: false, destroyed: false, writableLength: 0, writeHead: () => res, write: () => true, end: () => undefined, on: () => undefined };
    const hub = new LiveHub({ run: () => new Promise(() => undefined) }, () => undefined, 1_000_000);
    const id = hub.open('assaf', res as unknown as ServerResponse);
    if (!id.ok) throw new Error('not opened');
    const many = Array.from({ length: LIVE_LIMITS.topicsPerStream }, (_, i) => ({ topic: runTopic(`run-${String(i)}`), after: 0 }));
    expect(hub.change('assaf', id.value, { subscribe: many, unsubscribe: [] }).ok).toBe(true);
    expect(hub.change('assaf', id.value, { subscribe: [{ topic: runTopic('run-x'), after: 0 }], unsubscribe: [] })).toMatchObject({ ok: false, error: { code: 'refused' } });
    expect(hub.change('assaf', id.value, { subscribe: [{ topic: runTopic('run-x'), after: 0 }], unsubscribe: [runTopic('run-0')] }).ok).toBe(true);
    // subscribing again to one it carries is not one more
    expect(hub.change('assaf', id.value, { subscribe: [{ topic: runTopic('run-x'), after: 4 }], unsubscribe: [] }).ok).toBe(true);
    hub.close();
  });

  it('proves every source event by its topic\'s contract', () => {
    const ev = (type: string, data: string): SseEvent => ({ type, data, id: '' });
    expect(mapEvent('run:r1', { kind: 'run', run: 'r1' }, ev('engine', 'nope'), 0)).toEqual({ broken: 'an event is not JSON' });
    expect(mapEvent('run:r1', { kind: 'run', run: 'r1' }, ev('engine', '{"seq":1}'), 0)).toHaveProperty('broken');
    expect(mapEvent('run:r1', { kind: 'run', run: 'r1' }, ev('message', '{}'), 0)).toEqual({ skip: true });
    // ADR-0055: an event type a newer engine added keeps its place and is passed on as sent, so a
    // newer client reads it; a known event goes on with the fields this Gateway does not know
    const future = { seq: 1, at: '2026-12-06T10:00:00.000Z', type: 'FromTheFuture', what: 1 };
    expect(mapEvent('run:r1', { kind: 'run', run: 'r1' }, ev('engine', JSON.stringify(future)), 0)).toEqual({ frame: { kind: 'event', topic: 'run:r1', seq: 1, event: future }, seq: 1 });
    expect(mapEvent('run:r1', { kind: 'run', run: 'r1' }, ev('engine', JSON.stringify(future)), 1)).toHaveProperty('broken');
    expect(mapEvent('assistant:c1', { kind: 'assistant', conversation: 'c1' }, ev('delta', '{"x":1}'), 0)).toHaveProperty('broken');
    expect(mapEvent('assistant:c1', { kind: 'assistant', conversation: 'c1' }, ev('assistant', '{"x":1}'), 0)).toHaveProperty('broken');
    expect(mapEvent('assistant:c1', { kind: 'assistant', conversation: 'c1' }, ev('assistant', '['), 0)).toEqual({ broken: 'an event is not JSON' });
    expect(mapEvent('launch', { kind: 'launch' }, ev('message', '{'), 0)).toEqual({ broken: 'an event is not JSON' });
    expect(mapEvent('launch', { kind: 'launch' }, ev('other', '{}'), 0)).toEqual({ skip: true });
  });

  it('a source that throws, opens with no body, sends what is not bytes or breaks mid-stream ends its topic retryable; the hub reports each', async () => {
    const res = sink();
    const bad = (body: ReadableStream<unknown>): Response => ({ body } as unknown as Response);
    const sources = {
      run: (_p: string, runId: string): Promise<Result<Response>> => {
        if (runId === 'throws') return Promise.reject(new Error('down'));
        if (runId === 'empty') return Promise.resolve(ok(new Response(null)));
        if (runId === 'text') return Promise.resolve(ok(bad(new ReadableStream({ start: (c) => { c.enqueue('not bytes'); c.close(); } }))));
        return Promise.resolve(ok(bad(new ReadableStream({ start: (c) => { c.error(new Error('reset')); } }))));
      },
    };
    const said: string[] = [];
    const hub = new LiveHub(sources, (what) => said.push(what), 1_000_000);
    const id = hub.open('assaf', res.as);
    if (!id.ok) throw new Error('not opened');
    hub.change('assaf', id.value, { subscribe: ['throws', 'empty', 'text', 'breaks'].map((r) => ({ topic: runTopic(r), after: 0 })), unsubscribe: [] });
    await res.until(() => res.frames().filter((f) => f.kind === 'ended').length === 4);
    const ended = Object.fromEntries(res.frames().flatMap((f) => (f.kind === 'ended' ? [[f.topic, f.error]] : [])));
    for (const r of ['throws', 'empty', 'text', 'breaks']) expect(ended[runTopic(r)], r).toMatchObject({ code: 'unavailable', retryable: true });
    expect(ended[runTopic('empty')]).toMatchObject({ message: expect.stringContaining('no body') as unknown });
    expect(said.sort()).toEqual(['Could not open the source of run:throws', 'The source of run:breaks broke', 'The source of run:text broke']);
    hub.close();
  });

  it('a topic subscribed again while its old reader is still reading writes nothing more from the old one, and a closed stream writes nothing', async () => {
    const res = sink();
    let push: ((t: string) => void) | undefined;
    let end: (() => void) | undefined;
    const sources = {
      run: (_p: string, _r: string, after: number): Promise<Result<Response>> => {
        const body = new ReadableStream<Uint8Array>({
          start: (c) => {
            if (after === 0) {
              push = (t) => {
                c.enqueue(new TextEncoder().encode(t));
              };
              end = () => {
                c.close();
              };
            }
          },
        });
        return Promise.resolve(ok(new Response(body)));
      },
    };
    const hub = new LiveHub(sources, () => undefined, 5);
    const id = hub.open('assaf', res.as);
    if (!id.ok) throw new Error('not opened');
    const t = runTopic('r1');
    hub.change('assaf', id.value, { subscribe: [{ topic: t, after: 0 }], unsubscribe: [] });
    await res.until(() => push !== undefined);
    hub.change('assaf', id.value, { subscribe: [{ topic: t, after: 7 }], unsubscribe: [] });
    push?.(': still here\n\n');
    end?.();
    // the heartbeat shows the stream lives on; nothing of the old reader came through
    await res.until(() => res.text().includes(': ping'));
    expect(res.frames().map((f) => f.kind)).toEqual(['subscribed', 'subscribed']);
    res.close();
    expect(hub.count('assaf')).toBe(0);
    hub.close();
  });
  it('a single-topic stream is a view of the hub: the source\'s own form, a refusal before it opens, the end of its topic ends it', async () => {
    const bytes = (t: string): Response => new Response(new ReadableStream<Uint8Array>({ start: (c) => { c.enqueue(new TextEncoder().encode(t)); c.close(); } }));
    const delta = { conversation: 'c1', turn: 't1', text: 'hi', thought: false };
    const sources = {
      run: (_p: string, runId: string): Promise<Result<Response>> => (runId === 'gone' ? Promise.resolve({ ok: false as const, error: { code: 'not_found' as const, message: 'No run gone.', retryable: false, details: { run: 'gone' } } }) : new Promise<Result<Response>>(() => undefined)),
      assistant: (): Promise<Result<Response>> => Promise.resolve(ok(bytes(`event: delta\ndata: ${JSON.stringify(delta)}\n\n`))),
    };
    const hub = new LiveHub(sources, () => undefined, 1_000_000);
    const refused: unknown[] = [];
    const refuse = (e: unknown): void => {
      refused.push(e);
    };
    // a launch is no stream of its own, and a run that is not the person's is refused before anything is sent
    hub.view('assaf', 'launch', 0, sink().as, refuse);
    const gone = sink();
    hub.view('assaf', runTopic('gone'), 0, gone.as, refuse);
    await gone.until(() => refused.length === 2);
    expect(refused).toEqual([expect.objectContaining({ code: 'not_found' }), { code: 'not_found', message: 'No run gone.', retryable: false, details: { run: 'gone' } }]);
    expect(gone.text()).toBe('');
    // an Assistant's live words go out as its own deltas, and the response ends with the topic
    const talk = sink();
    hub.view('assaf', assistantTopic('c1'), 0, talk.as, refuse);
    await talk.until(() => (talk.as as unknown as { writableEnded: boolean }).writableEnded);
    expect(talk.text()).toBe(`event: delta\ndata: ${JSON.stringify(delta)}\n\n`);
    // a view is not one of the person's live streams; shutdown refuses one whose source never opened
    hub.view('assaf', runTopic('slow'), 0, sink().as, refuse);
    expect(hub.count('assaf')).toBe(0);
    hub.close();
    expect(refused.at(-1)).toMatchObject({ code: 'unavailable', message: expect.stringContaining('shutting down') as unknown });
  });
});

/** A Registry stand-in that keeps its own event stream: each `draft.save` writes a `DraftSaved`; a `refuse` save is refused and writes nothing. */
function eventRegistry(): { registry: TableRegistry; events: RegistryEvent[] } {
  const registry = new TableRegistry();
  const events: RegistryEvent[] = [];
  registry.answer = (r) => {
    if (r.type === 'events.read') {
      const b = r.body as { after: number; limit: number };
      const items = events.filter((e) => e.seq > b.after).slice(0, b.limit);
      return ok({ items, last: items.at(-1)?.seq ?? b.after, head: events.length });
    }
    if (r.type === 'draft.save') {
      const b = r.body as { project: string; expectedRevision: number };
      if (b.project === 'refuse') return fail('conflict', 'Stale.');
      const revision = b.expectedRevision + 1;
      events.push({ id: `e${String(events.length + 1)}`, v: 1, at: '2026-12-08T10:00:00.000Z', stream: 'registry', seq: events.length + 1, type: 'DraftSaved', body: { project: b.project, revision, hash: `sha256:${'2'.repeat(64)}` } });
      return ok({ project: b.project, name: b.project, revision, latest: 1, basedOn: 1, draftChanged: true, createdAt: '2026-12-08T10:00:00.000Z', updatedAt: '2026-12-08T10:00:00.000Z' });
    }
    return fail('invalid', `The stand-in has no answer for ${r.type}.`);
  };
  return { registry, events };
}

const save = (w: World, session: string, project: string, expectedRevision: number): Promise<{ status: number; body: unknown }> =>
  w.call('/v1/registry', { method: 'POST', session, key: newKey(), body: { type: 'draft.save', v: 1, body: { project, expectedRevision, doc: { format: 'flowbench.workflow/v1', harness: { name: 'h' }, library: {}, workflows: [], root: 'main' } } } });

describe('the registry topic (GW17, FLOW-120)', () => {
  it("one person's save reaches another person's open stream, pushed by the write, numbered by the Registry's seq", async () => {
    const { registry, events } = eventRegistry();
    const w = await world({ registry });
    worlds.push(w);
    const assaf = await w.signIn('assaf');
    const dana = await w.signIn('dana');
    expect((await save(w, assaf, 'p1', 1)).status).toBe(200);
    // dana's tab was open before: it follows from the head the Registry names
    const live = await Live.open(w, dana);
    expect(await live.change({ subscribe: [{ topic: REGISTRY_TOPIC, after: 1 }] })).toEqual({ status: 200, body: { topics: [REGISTRY_TOPIC] } });
    await live.until(() => live.of(REGISTRY_TOPIC).length === 1);
    expect(live.of(REGISTRY_TOPIC)).toEqual([{ kind: 'subscribed', topic: REGISTRY_TOPIC, after: 1 }]);
    // a refused command writes nothing, and wakes nobody into reading what is not there
    expect((await save(w, assaf, 'refuse', 1)).status).not.toBe(200);
    // assaf saves in another session: dana hears it on her open stream, with no reload and no poll
    expect((await save(w, assaf, 'p1', 2)).status).toBe(200);
    await live.until(() => live.seqs(REGISTRY_TOPIC).length === 1);
    expect(live.of(REGISTRY_TOPIC)[1]).toEqual({ kind: 'event', topic: REGISTRY_TOPIC, seq: 2, event: events[1] });
    // the Registry is read as the person, and only after a write (no poll while nothing changes)
    const reads = (): RequestEnvelope[] => registry.requests.filter((r) => r.type === 'events.read');
    expect(reads().every((r) => r.by.person === 'dana')).toBe(true);
    const before = reads().length;
    expect((await save(w, assaf, 'p2', 1)).status).toBe(200);
    await live.until(() => live.seqs(REGISTRY_TOPIC).length === 2);
    expect(live.seqs(REGISTRY_TOPIC)).toEqual([2, 3]);
    expect(reads().length).toBe(before + 1);
    // a tab that subscribes from an older seq gets every event after it, in order
    const again = await Live.open(w, assaf);
    await again.change({ subscribe: [{ topic: REGISTRY_TOPIC, after: 0 }] });
    await again.until(() => again.seqs(REGISTRY_TOPIC).length === 3);
    expect(again.seqs(REGISTRY_TOPIC)).toEqual([1, 2, 3]);
    live.ctl.abort();
    again.ctl.abort();
  });

  it('is no single-topic stream, a Gateway that does not follow the Registry says so, and its events are proven', async () => {
    const hub = new LiveHub({ run: () => new Promise<Result<Response>>(() => undefined) }, () => undefined, 1_000_000);
    const refused: unknown[] = [];
    hub.view('assaf', REGISTRY_TOPIC, 0, sink().as, (e) => refused.push(e));
    expect(refused).toEqual([expect.objectContaining({ code: 'not_found' })]);
    const res = sink();
    expect(hub.open('assaf', res.as).ok).toBe(true);
    const id = (/"stream":"([^"]+)"/.exec(res.text()) ?? [])[1] ?? '';
    hub.change('assaf', id, { subscribe: [{ topic: REGISTRY_TOPIC, after: 0 }], unsubscribe: [] });
    await res.until(() => res.text().includes('"ended"'));
    expect(res.text()).toContain('does not follow the Registry');
    hub.close();
    const of = { kind: 'registry' } as const;
    const e = { id: 'e1', v: 1, at: '2026-12-08T10:00:00.000Z', stream: 'registry', seq: 1, type: 'ProjectRenamed', body: { project: 'p1', revision: 2, name: 'New' } };
    const ev = (type: string, data: string, id = ''): SseEvent => ({ type, data, id });
    expect(mapEvent(REGISTRY_TOPIC, of, ev('registry', JSON.stringify(e), '1'), 0)).toEqual({ frame: { kind: 'event', topic: REGISTRY_TOPIC, seq: 1, event: e }, seq: 1 });
    expect(mapEvent(REGISTRY_TOPIC, of, ev('registry', JSON.stringify(e), '1'), 1)).toEqual({ broken: 'event 1 came after 1' });
    expect(mapEvent(REGISTRY_TOPIC, of, ev('registry', JSON.stringify({ ...e, body: {} }), '1'), 0)).toHaveProperty('broken');
    expect(mapEvent(REGISTRY_TOPIC, of, ev('registry', 'nope'), 0)).toEqual({ broken: 'an event is not JSON' });
    expect(mapEvent(REGISTRY_TOPIC, of, ev('engine', '{}'), 0)).toEqual({ skip: true });
    // ADR-0055: an event type a newer Registry added is passed on, numbered by its id
    const future = { ...e, type: 'ProjectArchived' };
    expect(mapEvent(REGISTRY_TOPIC, of, ev('registry', JSON.stringify(future), '1'), 0)).toEqual({ frame: { kind: 'event', topic: REGISTRY_TOPIC, seq: 1, event: future }, seq: 1 });
  });
});
