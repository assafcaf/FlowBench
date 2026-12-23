/**
 * The live stream's `registry` topic source (GW17, FLOW-120): the Registry's events from a seq,
 * page by page, woken by every command the Registry accepts through the Gateway, never polled.
 */
import { REGISTRY_LIMITS, SseParser, fail, ok, type RegistryEvent, type RequestEnvelope, type Result } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { IDLE_WAKES, RegistryFeed, askRegistry, type RegistryPort } from '../src/index.js';

const ev = (seq: number): RegistryEvent => ({ id: `e${String(seq)}`, v: 1, at: '2026-12-08T10:00:00.000Z', stream: 'registry', seq, type: 'DraftSaved', body: { project: 'p1', revision: seq + 1, hash: `sha256:${'3'.repeat(64)}` } });

/** A Registry port over an event list; `answer` may stand in for `events.read`. */
function port(events: RegistryEvent[]): RegistryPort & { reads: number; answer?: (r: RequestEnvelope) => Promise<Result<unknown>> } {
  const p: RegistryPort & { reads: number; answer?: (r: RequestEnvelope) => Promise<Result<unknown>> } = {
    reads: 0,
    handle(r) {
      if (r.type === 'events.read') {
        p.reads += 1;
        if (p.answer !== undefined) return p.answer(r);
        const b = r.body as { after: number; limit: number };
        const items = events.filter((e) => e.seq > b.after).slice(0, b.limit);
        return Promise.resolve(ok({ items, last: items.at(-1)?.seq ?? b.after, head: events.length }));
      }
      if (r.type === 'draft.save') {
        events.push(ev(events.length + 1));
        return Promise.resolve(ok({}));
      }
      return Promise.resolve(fail('invalid', 'no'));
    },
    ready: () => Promise.resolve(ok({ service: 'registry', version: '0', ready: true, checks: [] })),
  };
  return p;
}

const ids = { now: () => 0, requestId: () => 'r' };
const envelope = (type: string): RequestEnvelope => ({ id: 'x', type, v: 1, at: '2026-12-08T10:00:00.000Z', by: { client: 'web', person: 'assaf' }, idempotencyKey: 'k', body: {} });

/** Reads SSE events off a response until `n` have come or it ends. */
async function take(res: Response, n: number): Promise<{ seqs: number[]; done: boolean; reader: ReadableStreamDefaultReader<Uint8Array> }> {
  if (res.body === null) throw new Error('no body');
  const reader = res.body.getReader();
  const parser = new SseParser();
  const seqs: number[] = [];
  const text = new TextDecoder();
  while (seqs.length < n) {
    const c = await reader.read();
    if (c.done) return { seqs, done: true, reader };
    const bytes: unknown = c.value;
    if (!(bytes instanceof Uint8Array)) throw new Error('not bytes');
    for (const e of parser.push(text.decode(bytes, { stream: true }))) {
      expect(e.type).toBe('registry');
      const body = JSON.parse(e.data) as { seq: number };
      expect(e.id).toBe(String(body.seq));
      seqs.push(body.seq);
    }
  }
  return { seqs, done: false, reader };
}

describe('RegistryFeed (GW17, FLOW-120)', () => {
  it('sends what is after the seq page by page, then waits for an accepted command, not a refused one or a query', async () => {
    const events = Array.from({ length: REGISTRY_LIMITS.page + 2 }, (_, i) => ev(i + 1));
    const p = port(events);
    const feed = new RegistryFeed(p, ids);
    const watched = feed.watch();
    const ctl = new AbortController();
    const res = await feed.open('assaf', 1, ctl.signal);
    if (!res.ok) throw new Error(res.error.message);
    const got = await take(res.value, REGISTRY_LIMITS.page + 1);
    expect(got.seqs).toEqual(Array.from({ length: REGISTRY_LIMITS.page + 1 }, (_, i) => i + 2));
    // caught up: the reader waits for a write
    const pending = got.reader.read();
    await expect.poll(() => feed.waiters()).toBe(1);
    const reads = p.reads;
    await watched.handle(envelope('project.get'));
    await watched.handle(envelope('project.delete'));
    expect(feed.waiters()).toBe(1);
    expect(p.reads).toBe(reads);
    await watched.handle(envelope('draft.save'));
    const next = await pending;
    expect(new TextDecoder().decode(next.value)).toContain(`"seq":${String(REGISTRY_LIMITS.page + 3)}`);
    expect(await watched.ready()).toMatchObject({ ok: true });
    ctl.abort();
    await expect.poll(() => feed.waiters()).toBe(0);
    expect(await got.reader.read()).toEqual({ done: true, value: undefined });
  });

  it('passes on an event type a newer Registry added, in its place, so the topic never stops on one (ADR-0055)', async () => {
    const newer = { id: 'n', v: 1, at: '2026-12-08T10:00:00.000Z', stream: 'registry', seq: 2, type: 'SomethingNewer', body: { project: 'p1', revision: 3 } } as unknown as RegistryEvent;
    const p = port([ev(1), newer, ev(3)]);
    const feed = new RegistryFeed(p, ids);
    const ctl = new AbortController();
    const res = await feed.open('assaf', 0, ctl.signal);
    if (!res.ok) throw new Error(res.error.message);
    const got = await take(res.value, 3);
    expect(got.seqs).toEqual([1, 2, 3]);
    ctl.abort();
    // an event with no type at all still breaks the contract
    p.answer = () => Promise.resolve(ok({ items: [{ seq: 1 }], last: 1 }));
    expect((await feed.open('assaf', 0, new AbortController().signal)).ok).toBe(false);
    // the Gateway's door passes such a page on as it came
    const door = await askRegistry(p, { ...envelope('events.read'), body: { after: 0, limit: 10 } });
    expect(door.ok).toBe(false);
    delete p.answer;
    const page = await askRegistry(p, { ...envelope('events.read'), body: { after: 0, limit: 10 } });
    expect(page.ok ? (page.value as { items: Array<{ type: string }> }).items.map((e) => e.type) : []).toEqual(['DraftSaved', 'SomethingNewer', 'DraftSaved']);
  });

  it('a Registry that refuses, throws or breaks its contract refuses the topic; one that stops later ends it', async () => {
    const p = port([]);
    const feed = new RegistryFeed(p, ids);
    p.answer = () => Promise.resolve(fail('unavailable', 'The Registry is down.'));
    expect(await feed.open('assaf', 0, new AbortController().signal)).toMatchObject({ ok: false, error: { code: 'unavailable', message: 'The Registry is down.' } });
    p.answer = () => Promise.reject(new Error('boom'));
    expect(await feed.open('assaf', 0, new AbortController().signal)).toMatchObject({ ok: false, error: { message: expect.stringContaining('boom') as unknown } });
    p.answer = () => Promise.resolve(ok({ items: 'no' }));
    expect(await feed.open('assaf', 0, new AbortController().signal)).toMatchObject({ ok: false, error: { message: expect.stringContaining('registry/1') as unknown } });
    // opened, then the Registry stops answering: the stream ends, and the hub ends the topic retryable
    let n = 0;
    p.answer = () => {
      n += 1;
      return Promise.resolve(n === 1 ? ok({ items: [], last: 0, head: 0 }) : fail('unavailable', 'down'));
    };
    const res = await feed.open('assaf', 0, new AbortController().signal);
    if (!res.ok) throw new Error(res.error.message);
    feed.wake();
    expect((await take(res.value, 1)).done).toBe(true);
  });

  it('a reader woken IDLE_WAKES times with nothing new ends (R5); the client subscribes again', async () => {
    expect(IDLE_WAKES).toBe(1_000);
    const p = port([]);
    const feed = new RegistryFeed(p, ids, 3);
    const res = await feed.open('assaf', 0, new AbortController().signal);
    if (!res.ok) throw new Error(res.error.message);
    if (res.value.body === null) throw new Error('no body');
    const reader = res.value.body.getReader();
    const read = reader.read();
    for (let i = 0; i < 3; i++) {
      await expect.poll(() => feed.waiters()).toBe(1);
      feed.wake();
    }
    expect(await read).toEqual({ done: true, value: undefined });
  });
});
