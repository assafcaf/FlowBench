/** A turn's grant (GW13): the person's, for the project's draft only, while it lasts. */
import { fail, ok, type RequestEnvelope } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { GRANT_MS } from '../src/index.js';
import { TableRegistry, newKey, world } from './support.js';

const SUMMARY = { project: 'p1', name: 'P one', revision: 2, latest: 1, basedOn: 1, draftChanged: true, createdAt: '2026-12-02T10:00:00.000Z', updatedAt: '2026-12-02T10:00:00.000Z' };
const DOC = { format: 'flowbench.workflow/v1', harness: { name: 'h' }, library: {}, workflows: [], root: 'main' };

describe("a turn's grant (GW13)", () => {
  it('acts for its person on the draft, read and saved, with their own key', async () => {
    const registry = new TableRegistry();
    registry.answer = (r) => (r.type === 'draft.get' ? fail('not_found', 'Project p1 has no draft.') : ok(SUMMARY));
    const w = await world({ registry });
    try {
      const grant = w.gw.gateway.mintGrant('assaf');
      const key = newKey();
      const save = { type: 'draft.save', v: 1, body: { project: 'p1', expectedRevision: 1, doc: DOC } };
      expect(await w.call('/v1/registry', { method: 'POST', session: grant, key, body: save, headers: { 'flowbench-client': 'assistant-tools' } })).toEqual({ status: 200, body: SUMMARY });
      expect(registry.requests.at(-1)).toMatchObject({ type: 'draft.save', by: { person: 'assaf', client: 'assistant-tools' }, idempotencyKey: `assaf:${key}` } satisfies Partial<RequestEnvelope>);
      expect(await w.call('/v1/registry', { method: 'POST', session: grant, body: { type: 'draft.get', v: 1, body: { project: 'p1' } } })).toMatchObject({ status: 404, body: { message: 'Project p1 has no draft.' } });
      expect(registry.requests.at(-1)).toMatchObject({ type: 'draft.get', by: { person: 'assaf' } });
      // a save needs a key, as for a person
      expect(await w.call('/v1/registry', { method: 'POST', session: grant, body: save })).toMatchObject({ status: 400 });
      // kept only as a digest
      expect(JSON.stringify(w.gw.store)).not.toContain(grant);
    } finally {
      await w.close();
    }
  });

  it('reaches nothing else, and ends when its time is up', async () => {
    const w = await world();
    try {
      const grant = w.gw.gateway.mintGrant('assaf');
      const only = { status: 403, body: { code: 'refused', message: 'A grant reaches only the project draft: POST /v1/registry with draft.get or draft.save.' } };
      expect(await w.call('/v1/runs', { session: grant })).toMatchObject(only);
      expect(await w.call('/v1/me', { session: grant })).toMatchObject(only);
      expect(await w.call('/v1/registry', { method: 'POST', session: grant, key: newKey(), body: { type: 'version.publish', v: 1, body: {} } })).toMatchObject(only);
      expect(await w.call('/v1/registry', { method: 'POST', session: grant, body: { nonsense: true } })).toMatchObject({ status: 400 });
      expect(await w.call('/v1/registry', { method: 'POST', session: grant, key: 'bad key with spaces', body: {} })).toMatchObject({ status: 400 });
      expect(await w.call('/v1/registry', { method: 'POST', session: grant, headers: { 'flowbench-client': '!' }, body: {} })).toMatchObject({ status: 400 });
      w.clock.t += GRANT_MS;
      expect(await w.call('/v1/registry', { method: 'POST', session: grant, body: { type: 'draft.get', v: 1, body: { project: 'p1' } } })).toMatchObject({ status: 401 });
      expect(w.gw.gateway.sweep()).toBeGreaterThanOrEqual(1);
      // a grant whose person's tokens are revoked ends with them
      const g2 = w.gw.gateway.mintGrant('dana');
      w.gw.store.revoke('dana', w.clock.t);
      expect(await w.call('/v1/registry', { method: 'POST', session: g2, body: { type: 'draft.get', v: 1, body: { project: 'p1' } } })).toMatchObject({ status: 401 });
    } finally {
      await w.close();
    }
  });
});
