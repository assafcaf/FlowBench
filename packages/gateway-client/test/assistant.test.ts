import { ASSISTANT_CONTRACT, GATEWAY_CONTRACT } from '@flowbench/contracts';
import { describe, expect, it, vi } from 'vitest';
import { AssistantClient } from '../src/assistant.js';
import type { Fetch } from '../src/client.js';

interface Seen {
  url: string;
  init: RequestInit;
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
function fake(answer: (s: Seen, n: number) => Response | Promise<Response>): { f: Fetch; seen: Seen[] } {
  const seen: Seen[] = [];
  return {
    seen,
    f: async (url, init) => {
      seen.push({ url, init });
      return answer({ url, init }, seen.length);
    },
  };
}
const header = (s: Seen | undefined, name: string): string | undefined => (s?.init.headers as Record<string, string> | undefined)?.[name];
const bodyOf = (s: Seen | undefined): unknown => (typeof s?.init.body === 'string' ? JSON.parse(s.init.body) : undefined);

const AT = '2026-12-03T10:00:00.000Z';
const convo = { id: 'c1', profile: 'run-ask', ref: 'run-1', title: 'Why?', state: 'idle', last: 0, turns: 0, createdAt: AT, updatedAt: AT };
const ev = (seq: number, extra: Record<string, unknown> = { type: 'notice', text: 'n' }) => ({ seq, at: AT, conversation: 'c1', turn: 't1', ...extra });
const sse = (frames: string[]): Response =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(c) {
        for (const f of frames) c.enqueue(new TextEncoder().encode(f));
        c.close();
      },
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );
const frame = (e: unknown, type = 'assistant') => `${type === 'assistant' ? `id: ${String((e as { seq: number }).seq)}\n` : ''}event: ${type}\ndata: ${JSON.stringify(e)}\n\n`;

describe('AssistantClient (assistant-api/1 through the Gateway)', () => {
  it('names the Gateway contract and its client, sends the key, and proves each answer', async () => {
    const { f, seen } = fake((s) => {
      if (s.url.endsWith('/profiles')) return json(200, { profiles: [{ name: 'run-ask', description: 'Ask' }] });
      if (s.url.includes('/turns') || s.url.endsWith('/stop') || s.url.endsWith('/answers')) return json(200, { conversation: 'c1', turn: 't1', seq: 1 });
      if (s.url.includes('/events')) return json(200, { conversation: 'c1', events: [ev(1)], last: 1 });
      if (s.init.method === 'DELETE') return json(200, { conversation: 'c1' });
      if (s.url.includes('/conversations?') || (s.url.endsWith('/conversations') && s.init.method === 'GET')) return json(200, { conversations: [convo] });
      return json(200, convo);
    });
    const c = new AssistantClient({ url: '/door', client: 'web', session: () => 's1', fetch: f });
    expect(await c.profiles()).toEqual({ ok: true, value: { profiles: [{ name: 'run-ask', description: 'Ask' }] } });
    expect(seen[0]?.url).toBe('/door/v1/assistant/profiles');
    expect([header(seen[0], 'flowbench-contract'), header(seen[0], 'flowbench-client'), header(seen[0], 'authorization')]).toEqual([GATEWAY_CONTRACT, 'web', 'Bearer s1']);
    expect((await c.conversations({ profile: 'run-ask', ref: 'run-1' })).ok).toBe(true);
    expect(seen[1]?.url).toBe('/door/v1/assistant/conversations?profile=run-ask&ref=run-1');
    expect((await c.conversations()).ok).toBe(true);
    expect(seen[2]?.url).toBe('/door/v1/assistant/conversations');
    expect(await c.conversation('c1')).toEqual({ ok: true, value: convo });
    expect((await c.create('k1', { profile: 'run-ask', ref: 'run-1' })).ok).toBe(true);
    expect([seen[4]?.init.method, header(seen[4], 'idempotency-key'), bodyOf(seen[4])]).toEqual(['POST', 'k1', { profile: 'run-ask', ref: 'run-1' }]);
    expect((await c.send('k2', 'c1', { text: 'hi' })).ok).toBe(true);
    expect([seen[5]?.url, bodyOf(seen[5])]).toEqual(['/door/v1/assistant/conversations/c1/turns', { text: 'hi' }]);
    expect((await c.stop('k3', 'c1')).ok).toBe(true);
    expect(bodyOf(seen[6])).toEqual({});
    expect((await c.answer('k4', 'c1', { question: 'q1', option: 'yes' })).ok).toBe(true);
    expect(bodyOf(seen[7])).toEqual({ question: 'q1', option: 'yes' });
    expect((await c.events('c1', 2, 10)).ok).toBe(true);
    expect(seen[8]?.url).toBe('/door/v1/assistant/conversations/c1/events?after=2&limit=10');
    expect((await c.events('c1')).ok).toBe(true);
    expect(await c.remove('k5', 'c1')).toEqual({ ok: true, value: { conversation: 'c1' } });
    expect([seen[10]?.init.method, seen[10]?.init.body]).toEqual(['DELETE', undefined]);
  });

  it('1.1: sends the turn mode, reads the read grants and forgets one with its key', async () => {
    const { f, seen } = fake((s) => {
      if (s.url.includes('/turns')) return json(200, { conversation: 'c1', turn: 't1', seq: 1 });
      if (s.init.method === 'DELETE') return json(200, { folders: ['/b'] });
      return json(200, { folders: ['/a b', '/b'] });
    });
    const c = new AssistantClient({ url: '/door', client: 'web', fetch: f });
    expect((await c.send('k1', 'c1', { text: 'change it', mode: 'edit', attachments: [{ kind: 'text', name: 'a.md', text: 'x' }] })).ok).toBe(true);
    expect(bodyOf(seen[0])).toEqual({ text: 'change it', mode: 'edit', attachments: [{ kind: 'text', name: 'a.md', text: 'x' }] });
    expect(await c.readGrants()).toEqual({ ok: true, value: { folders: ['/a b', '/b'] } });
    expect([seen[1]?.init.method, seen[1]?.url]).toEqual(['GET', '/door/v1/assistant/read-grants']);
    expect(await c.forgetReadGrant('k2', '/a b')).toEqual({ ok: true, value: { folders: ['/b'] } });
    expect([seen[2]?.init.method, seen[2]?.url, header(seen[2], 'idempotency-key'), seen[2]?.init.body]).toEqual(['DELETE', '/door/v1/assistant/read-grants?folder=%2Fa+b', 'k2', undefined]);
  });

  it('1.3: checks the agent, reads the settings and saves them with their key', async () => {
    const { f, seen } = fake((s) => (s.url.endsWith('/agent') ? json(200, { ok: false, error: 'not signed in', checkedAt: '2026-12-03T10:00:00.000Z' }) : json(200, { model: 'fast' })));
    const c = new AssistantClient({ url: '/door', client: 'web', fetch: f });
    expect(await c.agent()).toEqual({ ok: true, value: { ok: false, error: 'not signed in', checkedAt: '2026-12-03T10:00:00.000Z' } });
    expect([seen[0]?.init.method, seen[0]?.url]).toEqual(['GET', '/door/v1/assistant/agent']);
    expect(await c.settings()).toEqual({ ok: true, value: { model: 'fast' } });
    expect(await c.saveSettings('k1', { model: 'fast' })).toEqual({ ok: true, value: { model: 'fast' } });
    expect([seen[2]?.init.method, seen[2]?.url, header(seen[2], 'idempotency-key'), bodyOf(seen[2])]).toEqual(['PUT', '/door/v1/assistant/settings', 'k1', { model: 'fast' }]);
  });

  it('1.1: a read grants answer outside the contract is refused', async () => {
    const { f } = fake(() => json(200, { folders: 'x' }));
    const c = new AssistantClient({ url: '/door', client: 'web', fetch: f });
    expect(await c.readGrants()).toMatchObject({ ok: false, error: { code: 'unavailable', message: expect.stringContaining('GET /read-grants') as string } });
  });

  it('a refusal is the service error; anything else is unavailable, naming what broke', async () => {
    const answers = [
      json(404, { code: 'not_found', message: 'No such conversation.', retryable: false }),
      new Response('oops', { status: 502 }),
      json(400, { nope: 1 }),
      new Response('not json', { status: 200 }),
      json(200, { profiles: 'x' }),
    ];
    const { f } = fake((_s, n) => answers[n - 1] ?? json(200, {}));
    const c = new AssistantClient({ url: '/door', client: 'web', fetch: f });
    expect(await c.conversation('c9')).toEqual({ ok: false, error: { code: 'not_found', message: 'No such conversation.', retryable: false } });
    expect(await c.profiles()).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(await c.profiles()).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(await c.profiles()).toMatchObject({ ok: false, error: { code: 'unavailable', message: expect.stringContaining('not JSON') as string } });
    expect(await c.profiles()).toMatchObject({ ok: false, error: { code: 'unavailable', message: expect.stringContaining(`broke ${ASSISTANT_CONTRACT}`) as string } });
    const down = new AssistantClient({ url: '/door', client: 'web', fetch: () => Promise.reject(new Error('refused')) });
    expect(await down.profiles()).toMatchObject({ ok: false, error: { code: 'unavailable', message: expect.stringContaining('refused') as string } });
  });

  it('streams stored events gap-free and live deltas; a dropped link resumes from the last event; a refusal ends it', async () => {
    const delta = { conversation: 'c1', turn: 't1', text: 'Hel', thought: false };
    const { f, seen } = fake((_s, n) => {
      if (n === 1) return Promise.reject(new Error('reset'));
      if (n === 2) return json(503, { code: 'unavailable', message: 'Busy.', retryable: true });
      if (n === 3) return sse([frame(ev(1)), ': keep-alive\n\n', frame(delta, 'delta'), 'event: other\ndata: {}\n\n']);
      if (n === 4) return sse([frame(ev(2))]);
      return json(404, { code: 'not_found', message: 'Not yours.', retryable: false });
    });
    const c = new AssistantClient({ url: '/door', client: 'web', fetch: f });
    const got: unknown[] = [];
    const tries: number[] = [];
    const it = c.stream('c1', 0, new AbortController().signal, (n) => {
      tries.push(n);
      return Promise.resolve();
    });
    let r = await it.next();
    while (r.done !== true) {
      got.push(r.value);
      r = await it.next();
    }
    expect(got).toEqual([{ kind: 'event', event: ev(1) }, { kind: 'delta', delta }, { kind: 'event', event: ev(2) }]);
    expect(r.value).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(seen.map((s) => header(s, 'last-event-id'))).toEqual(['0', '0', '0', '1', '2']);
    expect(tries).toEqual([1, 2, 1, 1]);
  });

  it('a stream that breaks the contract ends, naming what broke; an aborted one ends quietly', async () => {
    const run = async (body: Response | (() => Promise<Response>), signal = new AbortController().signal) => {
      const c = new AssistantClient({ url: '/door', client: 'web', fetch: () => (typeof body === 'function' ? body() : Promise.resolve(body)) });
      const it = c.stream('c1', 0, signal);
      let r = await it.next();
      while (r.done !== true) r = await it.next();
      return r.value;
    };
    expect(await run(sse(['event: assistant\ndata: {\n\n']))).toMatchObject({ ok: false, error: { message: expect.stringContaining('not JSON') as string } });
    expect(await run(sse([frame({ seq: 1 })]))).toMatchObject({ ok: false, error: { message: expect.stringContaining('an event of c1') as string } });
    expect(await run(sse([frame(ev(2))]))).toMatchObject({ ok: false, error: { message: expect.stringContaining('sent event 2 after 0') as string } });
    expect(await run(sse(['event: delta\ndata: {}\n\n']))).toMatchObject({ ok: false, error: { message: expect.stringContaining('a delta of c1') as string } });
    expect(await run(new Response(null, { status: 200 }))).toMatchObject({ ok: false, error: { message: expect.stringContaining('no body') as string } });
    const gone = new AbortController();
    gone.abort();
    expect(await run(sse([]), gone.signal)).toEqual({ ok: true, value: null });
    const later = new AbortController();
    expect(
      await run(() => {
        later.abort();
        return Promise.reject(new Error('aborted'));
      }, later.signal),
    ).toEqual({ ok: true, value: null });
    const mid = new AbortController();
    const breaking = new Response(
      new ReadableStream<Uint8Array>({
        pull(ctl) {
          mid.abort();
          ctl.error(new Error('cut'));
        },
      }),
      { status: 200 },
    );
    expect(await run(breaking, mid.signal)).toEqual({ ok: true, value: null });
    const ended = new AbortController();
    const quiet = new Response(
      new ReadableStream<Uint8Array>({
        start(ctl) {
          ended.abort();
          ctl.close();
        },
      }),
      { status: 200 },
    );
    expect(await run(quiet, ended.signal)).toEqual({ ok: true, value: null });
  });

  it("uses the platform's fetch and retries at once unless told how to wait", async () => {
    let n = 0;
    vi.stubGlobal('fetch', (_u: string, _i: RequestInit) => {
      n++;
      return Promise.resolve(n === 1 ? json(503, { code: 'unavailable', message: 'Busy.', retryable: true }) : json(404, { code: 'not_found', message: 'Gone.', retryable: false }));
    });
    try {
      const c = new AssistantClient({ url: '/door', client: 'web' });
      const it = c.stream('c1', 0, new AbortController().signal);
      const r = await it.next();
      expect([r.done, r.value]).toEqual([true, { ok: false, error: { code: 'not_found', message: 'Gone.', retryable: false } }]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
