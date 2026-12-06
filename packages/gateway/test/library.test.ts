import { fail, ok, type Readiness, type RequestEnvelope, type Result } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { libraryProbe, type LibraryPort } from '../src/index.js';
import { newKey, world } from './support.js';

class TableLibrary implements LibraryPort {
  requests: RequestEnvelope[] = [];
  readiness: Result<Readiness> = ok({ service: 'library', version: '0.1.0', ready: true, checks: [{ name: 'store', ok: true }] });
  answer: (r: RequestEnvelope) => Result<unknown> = () => ok({ items: [] });
  handle(r: RequestEnvelope): Promise<Result<unknown>> {
    this.requests.push(r);
    return Promise.resolve(this.answer(r));
  }
  ready(): Promise<Result<Readiness>> {
    return Promise.resolve(this.readiness);
  }
}

describe('the Library through the Gateway (docs/library-spec.md §6)', () => {
  it('passes a query and a keyed command on as the person, and proves the answer', async () => {
    const library = new TableLibrary();
    const w = await world({ library });
    try {
      const assaf = await w.signIn('assaf');
      const list = { type: 'entity.list', v: 1, body: { kind: 'agent' } };
      expect(await w.call('/v1/library', { method: 'POST', session: assaf, key: newKey(), body: list, headers: { 'flowbench-client': 'web' } })).toEqual({ status: 200, body: { items: [] } });
      expect(library.requests.at(-1)).toMatchObject({ type: 'entity.list', by: { person: 'assaf', client: 'web' }, body: list.body });
      expect(library.requests.at(-1)?.idempotencyKey).toBeUndefined();
      // a command needs a key, kept as the person's own
      const retire = { type: 'entity.retire', v: 1, body: { kind: 'agent', name: 'a', expectedRevision: 1 } };
      expect(await w.call('/v1/library', { method: 'POST', session: assaf, body: retire })).toMatchObject({ status: 400, body: { message: expect.stringContaining('idempotency-key') as string } });
      const key = newKey();
      library.answer = () => fail('not_found', 'There is no agent a.');
      expect(await w.call('/v1/library', { method: 'POST', session: assaf, key, body: retire })).toMatchObject({ status: 404 });
      expect(library.requests.at(-1)?.idempotencyKey).toBe(`assaf:${key}`);
      // an answer outside library/1.0, or to a type it has none for, is the Library's fault
      library.answer = () => ok({ nope: true });
      expect(await w.call('/v1/library', { method: 'POST', session: assaf, body: list })).toMatchObject({ status: 503, body: { message: expect.stringContaining('library/1.0 does not allow') as string } });
      expect(await w.call('/v1/library', { method: 'POST', session: assaf, body: { type: 'no.such', v: 1, body: {} } })).toMatchObject({ status: 503, body: { message: expect.stringContaining('has no answer for') as string } });
      // by POST, with a well-formed key and body
      expect((await w.call('/v1/library', { session: assaf })).status).toBe(405);
      expect(await w.call('/v1/library', { method: 'POST', session: assaf, key: 'has space', body: list })).toMatchObject({ status: 400 });
      expect(await w.call('/v1/library', { method: 'POST', session: assaf, body: { ...list, v: 2 } })).toMatchObject({ status: 400 });
      const raw = await fetch(`${w.gw.url}/v1/library`, { method: 'POST', headers: { 'flowbench-contract': 'gateway/2.0', authorization: `Bearer ${assaf}` }, body: '{' });
      expect(raw.status).toBe(400);
      // the Library is one of the Gateway's readiness checks
      expect(await (await fetch(`${w.gw.url}/readyz`)).json()).toMatchObject({ checks: expect.arrayContaining([{ name: 'library', ok: true }]) as unknown });
    } finally {
      await w.close();
    }
  });

  it('a Gateway started without a Library says so', async () => {
    const w = await world();
    try {
      const assaf = await w.signIn('assaf');
      expect(await w.call('/v1/library', { method: 'POST', session: assaf, body: { type: 'entity.list', v: 1, body: {} } })).toMatchObject({ status: 503, body: { message: expect.stringContaining('has no Library') as string } });
    } finally {
      await w.close();
    }
  });

  it("reads the Library's readiness as one check", async () => {
    const library = new TableLibrary();
    expect(await libraryProbe(library)).toEqual({ name: 'library', ok: true });
    library.readiness = ok({ service: 'library', version: '0.1.0', ready: false, checks: [{ name: 'store', ok: false, reason: 'Locked.' }] });
    expect(await libraryProbe(library)).toEqual({ name: 'library', ok: false, reason: 'The Library is not ready: Locked.' });
    library.readiness = ok({ service: 'library', version: '0.1.0', ready: false, checks: [] });
    expect(await libraryProbe(library)).toEqual({ name: 'library', ok: false, reason: 'The Library is not ready: it gives no reason' });
    library.readiness = fail('unavailable', 'Down.');
    expect(await libraryProbe(library)).toEqual({ name: 'library', ok: false, reason: 'Down.' });
  });
});
