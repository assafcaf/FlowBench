/** QA P16-1: the one quiet line while an update waits, read from the Gateway's /readyz `pending`. */
import { UPDATE_PENDING } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { pendingOf, readPending } from '../../src/shell/UpdateBanner';
import { pending, watchPending } from '../../src/shell/pending';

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

  it('is read once for the whole app however many places watch it, and kept where every button reads it (QA P16-3)', async () => {
    let reads = 0;
    const read = (): Promise<string | undefined> => {
      reads += 1;
      return Promise.resolve(UPDATE_PENDING);
    };
    const stopA = watchPending(read);
    const stopB = watchPending(read);
    await expect.poll(() => pending.getState().line).toBe(UPDATE_PENDING);
    expect(reads).toBe(1);
    stopA();
    stopB();
    pending.setState({ line: undefined });
  });
});
