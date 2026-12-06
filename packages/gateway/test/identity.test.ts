import { describe, expect, it } from 'vitest';
import { TOKENS, newKey, settled, startOf, world } from './support.js';

describe('who a request is (GW2, GW3)', () => {
  it('signs a person in with their access token, and the session says who they are until it ends', async () => {
    const w = await world();
    try {
      const r = await w.call('/v1/sign-in', { method: 'POST', body: { token: TOKENS.assaf } });
      expect(r).toEqual({ status: 200, body: { session: expect.any(String) as string, person: 'assaf', expiresAt: '2026-12-02T11:00:00.000Z' } });
      const session = (r.body as { session: string }).session;
      expect(await w.call('/v1/me', { session })).toEqual({ status: 200, body: { person: 'assaf', expiresAt: '2026-12-02T11:00:00.000Z' } });
      // the session is kept only as its digest
      expect(JSON.stringify(w.gw.store.session(session, w.clock.t))).not.toContain(session);
      w.clock.t += 60 * 60 * 1000;
      expect(await w.call('/v1/me', { session })).toMatchObject({ status: 401, body: { code: 'refused' } });
      expect(w.gw.gateway.sweep()).toBe(1);
    } finally {
      await w.close();
    }
  });

  it('refuses a token it did not issue, a revoked one, and a request with no session', async () => {
    const w = await world();
    try {
      expect(await w.call('/v1/sign-in', { method: 'POST', body: { token: 'not-a-token' } })).toMatchObject({ status: 401, body: { code: 'refused', message: expect.stringContaining('was not issued') as string } });
      const session = await w.signIn('dana');
      expect(w.gw.store.revoke('dana', w.clock.t)).toBe(1);
      // revoking ends the person's sessions too
      expect((await w.call('/v1/me', { session })).status).toBe(401);
      expect((await w.call('/v1/sign-in', { method: 'POST', body: { token: TOKENS.dana } })).status).toBe(401);
      expect((await w.call('/v1/runs')).status).toBe(401);
      expect((await w.call('/v1/runs', { session: 'made-up' })).status).toBe(401);
      expect(await w.call('/v1/sign-in', { method: 'POST', body: {} })).toMatchObject({ status: 400, body: { code: 'invalid' } });
      expect((await w.call('/v1/sign-in')).status).toBe(405);
    } finally {
      await w.close();
    }
  });

  it('signs out: the session ends at once', async () => {
    const w = await world();
    try {
      const session = await w.signIn('assaf');
      expect(await w.call('/v1/sign-out', { method: 'POST', session })).toEqual({ status: 200, body: { signedOut: true } });
      expect((await w.call('/v1/me', { session })).status).toBe(401);
      const again = await w.signIn('assaf');
      expect((await w.call('/v1/sign-out', { session: again })).status).toBe(405);
      expect((await w.call('/v1/me', { method: 'POST', session: again })).status).toBe(405);
    } finally {
      await w.close();
    }
  });

  it('a client cannot act as someone else: a body that names a person is refused, and the engine records the signed-in person', async () => {
    const w = await world({ hold: true });
    try {
      const session = await w.signIn('assaf');
      const started = await w.call('/v1/runs', { method: 'POST', session, key: newKey(), body: startOf(w.base), headers: { 'flowbench-client': 'cli' } });
      expect(started.status).toBe(200);
      const runId = (started.body as { runId: string }).runId;
      // ADR-0055: a command is read strictly, so a field the engine does not take (here, who acts) is refused, never dropped
      const forged = await w.call(`/v1/runs/${runId}/commands`, { method: 'POST', session, key: newKey(), body: { type: 'abandon', body: { why: 'Wrong ticket.', by: 'dana' } } });
      expect(forged).toMatchObject({ status: 400, body: { code: 'invalid', message: expect.stringContaining('"by"') as string } });
      const gone = await w.call(`/v1/runs/${runId}/commands`, { method: 'POST', session, key: newKey(), body: { type: 'abandon', body: { why: 'Wrong ticket.' } } });
      expect(gone.status).toBe(200);
      await settled(w, runId);
      const page = await w.call(`/v1/runs/${runId}/events`, { session });
      const events = (page.body as { events: Array<{ type: string; by?: string }> }).events;
      expect(events.at(-1)).toMatchObject({ type: 'RunEnded', result: 'abandoned', by: 'assaf' });
      expect(await w.call('/v1/me', { session, headers: { 'flowbench-client': 'Not A Name' } })).toMatchObject({ status: 400, body: { code: 'invalid' } });
    } finally {
      await w.close();
    }
  });
});
