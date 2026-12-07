/** QA P16-1: the one quiet line while an update waits, read from the Gateway's /readyz `pending`. */
import { UPDATE_PENDING } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { pendingOf, readPending } from '../../src/shell/UpdateBanner';

const readyz = (extra: Record<string, unknown> = {}) => ({ service: 'gateway', version: '0.1.0', ready: true, checks: [], ...extra });

describe('the update banner (QA P16-1)', () => {
  it('shows the Gateway\'s line while an update waits, and nothing otherwise', () => {
    expect(pendingOf(readyz({ pending: UPDATE_PENDING }))).toBe(UPDATE_PENDING);
    expect(pendingOf(readyz())).toBeUndefined();
    // an answer it cannot read (a static build's page, an error) shows nothing
    expect(pendingOf('<!doctype html>')).toBeUndefined();
    expect(pendingOf({ code: 'unavailable', message: 'down' })).toBeUndefined();
  });

  it('asks through the door as the web app, and a Gateway it cannot reach shows nothing', async () => {
    const asked: Array<[string, RequestInit | undefined]> = [];
    const answer = (body: unknown): typeof fetch => (async (url: string | URL | Request, init?: RequestInit) => {
      asked.push([String(url), init]);
      return Response.json(body);
    }) as typeof fetch;
    expect(await readPending(answer(readyz({ pending: UPDATE_PENDING })))).toBe(UPDATE_PENDING);
    expect(asked[0]).toEqual(['/__flowbench/gateway/readyz', { headers: { 'flowbench-client': 'web' } }]);
    expect(await readPending((() => Promise.reject(new Error('offline'))) as typeof fetch)).toBeUndefined();
  });
});
