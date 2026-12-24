import { fail, ok, type RequestEnvelope } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { registryPlans, registryProbe } from '../src/index.js';
import { TableRegistry, V1, newKey, world } from './support.js';

const SUMMARY = { project: 'p1', name: 'P one', revision: 2, latest: 1, basedOn: 1, draftChanged: true, createdAt: '2026-12-02T10:00:00.000Z', updatedAt: '2026-12-02T10:00:00.000Z' };
const DOC = { format: 'flowbench.workflow/v1', harness: { name: 'h' }, library: {}, workflows: [], root: 'main' };

describe('the Registry through the Gateway (GW9)', () => {
  it('passes a command on as the person, with their own key, and the proven answer back', async () => {
    const registry = new TableRegistry();
    registry.answer = () => ok(SUMMARY);
    const w = await world({ registry });
    try {
      const assaf = await w.signIn('assaf');
      const key = newKey();
      const call = { type: 'draft.save', v: 1, body: { project: 'p1', expectedRevision: 1, doc: DOC } };
      const r = await w.call('/v1/registry', { method: 'POST', session: assaf, key, body: call, headers: { 'flowbench-client': 'web' } });
      expect(r).toEqual({ status: 200, body: SUMMARY });
      const sent = registry.requests.at(-1) as RequestEnvelope;
      expect(sent).toMatchObject({ type: 'draft.save', v: 1, by: { person: 'assaf', client: 'web' }, idempotencyKey: `assaf:${key}`, body: call.body });
      expect(sent.at).toBe(new Date(w.clock.t).toISOString());
    } finally {
      await w.close();
    }
  });

  it('a client cannot name who acts or fill the envelope: only type, v and body are taken', async () => {
    const w = await world();
    try {
      const assaf = await w.signIn('assaf');
      for (const extra of [{ by: { person: 'dana', client: 'web' } }, { idempotencyKey: 'dana:k' }, { id: 'x' }]) {
        const r = await w.call('/v1/registry', { method: 'POST', session: assaf, key: newKey(), body: { type: 'draft.save', v: 1, body: {}, ...extra } });
        expect(r).toMatchObject({ status: 400, body: { code: 'invalid' } });
      }
      // ADR-0067: nor say an agent sent it (only the Gateway sets via, on a grant's request)
      const via = await w.call('/v1/registry', { method: 'POST', session: assaf, key: newKey(), body: { type: 'proposal.open', v: 1, body: { project: 'p1', proposal: 'a', version: 1, via: 'grant' } } });
      expect(via).toMatchObject({ status: 400, body: { code: 'invalid', message: expect.stringContaining('may not name via') as unknown } });
      expect(w.registry.requests).toEqual([]);
    } finally {
      await w.close();
    }
  });

  it('a command needs a key; a query takes none, and one sent is not passed on', async () => {
    const registry = new TableRegistry();
    registry.answer = (r) => (r.type === 'project.get' ? ok(SUMMARY) : fail('invalid', 'unexpected'));
    const w = await world({ registry });
    try {
      const assaf = await w.signIn('assaf');
      const keyless = await w.call('/v1/registry', { method: 'POST', session: assaf, body: { type: 'project.create', v: 1, body: {} } });
      expect(keyless).toMatchObject({ status: 400, body: { code: 'invalid', message: expect.stringContaining('idempotency-key') as string } });
      expect(registry.requests).toEqual([]);
      const get = { type: 'project.get', v: 1, body: { project: 'p1' } };
      expect(await w.call('/v1/registry', { method: 'POST', session: assaf, body: get })).toEqual({ status: 200, body: SUMMARY });
      expect(await w.call('/v1/registry', { method: 'POST', session: assaf, key: newKey(), body: get })).toEqual({ status: 200, body: SUMMARY });
      expect(registry.requests.map((r) => r.idempotencyKey)).toEqual([undefined, undefined]);
      expect(registry.requests.map((r) => r.by)).toEqual([
        { person: 'assaf', client: 'api' },
        { person: 'assaf', client: 'api' },
      ]);
    } finally {
      await w.close();
    }
  });

  it("passes the Registry's refusal on, and names an answer outside registry/1.1 as the Registry's fault", async () => {
    const registry = new TableRegistry();
    const w = await world({ registry });
    try {
      const assaf = await w.signIn('assaf');
      const get = { type: 'project.get', v: 1, body: { project: 'p1' } };
      registry.answer = () => fail('not_found', 'There is no project p1.');
      expect(await w.call('/v1/registry', { method: 'POST', session: assaf, body: get })).toEqual({ status: 404, body: { code: 'not_found', message: 'There is no project p1.', retryable: false } });
      registry.answer = () => ok({ project: 'p1' });
      expect(await w.call('/v1/registry', { method: 'POST', session: assaf, body: get })).toMatchObject({ status: 503, body: { code: 'unavailable', message: expect.stringContaining('"project.get" with something registry/1.1 does not allow') as string } });
      // a type the Registry has no answer for, answered anyway
      registry.answer = () => ok({});
      expect(await w.call('/v1/registry', { method: 'POST', session: assaf, body: { type: 'no.such', v: 1, body: {} } })).toMatchObject({ status: 503, body: { message: expect.stringContaining('has no answer for') as string } });
    } finally {
      await w.close();
    }
  });

  it('is for a signed-in person, by POST, with a well-formed key and body', async () => {
    const w = await world();
    try {
      const get = { type: 'project.get', v: 1, body: { project: 'p1' } };
      expect((await w.call('/v1/registry', { method: 'POST', body: get })).status).toBe(401);
      const assaf = await w.signIn('assaf');
      expect((await w.call('/v1/registry', { session: assaf })).status).toBe(405);
      expect(await w.call('/v1/registry', { method: 'POST', session: assaf, key: 'has space', body: get })).toMatchObject({ status: 400, body: { code: 'invalid' } });
      expect(await w.call('/v1/registry', { method: 'POST', session: assaf, body: { ...get, v: 2 } })).toMatchObject({ status: 400, body: { code: 'invalid' } });
      const raw = await fetch(`${w.gw.url}/v1/registry`, { method: 'POST', headers: { 'flowbench-contract': 'gateway/1.1', authorization: `Bearer ${assaf}` }, body: '{' });
      expect(raw.status).toBe(400);
      expect(w.registry.requests).toEqual([]);
    } finally {
      await w.close();
    }
  });
});

describe('plans from the Registry (GW5)', () => {
  const ids = { now: () => Date.UTC(2026, 11, 2, 10), requestId: () => 'req-1' };

  it('asks version.plan on its own account and answers the plan with its harness', async () => {
    const registry = new TableRegistry();
    const plans = registryPlans(registry, ids);
    expect(await plans.plan('p1', 1)).toEqual(ok(V1));
    expect(registry.requests).toEqual([{ id: 'req-1', type: 'version.plan', v: 1, at: '2026-12-02T10:00:00.000Z', by: { client: 'gateway' }, body: { project: 'p1', version: 1 } }]);
    expect(await plans.plan('p1', 2)).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('refuses a plan the Registry answers outside registry/1.1', async () => {
    const registry = new TableRegistry([{ ...V1, harness: 'not a hash' }]);
    expect(await registryPlans(registry, ids).plan('p1', 1)).toMatchObject({ ok: false, error: { code: 'unavailable', message: expect.stringContaining('"version.plan" with something registry/1.1 does not allow') as string } });
  });

  it("reads the Registry's readiness as one check", async () => {
    const registry = new TableRegistry();
    expect(await registryProbe(registry)).toEqual({ name: 'registry', ok: true });
    registry.readiness = ok({
      service: 'registry',
      version: '0.1.0',
      ready: false,
      checks: [
        { name: 'store', ok: false, reason: 'Locked.' },
        { name: 'definitions', ok: false, reason: 'No compiler.' },
      ],
    });
    expect(await registryProbe(registry)).toEqual({ name: 'registry', ok: false, reason: 'The Registry is not ready: Locked.; No compiler.' });
    registry.readiness = ok({ service: 'registry', version: '0.1.0', ready: false, checks: [] });
    expect(await registryProbe(registry)).toEqual({ name: 'registry', ok: false, reason: 'The Registry is not ready: it gives no reason' });
  });
});
