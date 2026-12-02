import { CONTRACT_HEADER, GATEWAY_CONTRACT } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { newKey, settled, startOf, world, type World } from './support.js';

/** Read the stream until `done` says so; the ids it carried. */
async function read(w: World, path: string, session: string, headers: Record<string, string>, done: (text: string) => boolean, ctl: AbortController): Promise<{ status: number; type: string | null; ids: number[] }> {
  const r = await fetch(`${w.gw.url}${path}`, { headers: { [CONTRACT_HEADER]: GATEWAY_CONTRACT, authorization: `Bearer ${session}`, ...headers }, signal: ctl.signal });
  const reader = r.body?.getReader();
  if (reader === undefined) throw new Error('no body');
  let text = '';
  while (!done(text)) {
    const chunk = await reader.read();
    if (chunk.done) break;
    text += new TextDecoder().decode(chunk.value as Uint8Array);
  }
  return { status: r.status, type: r.headers.get('content-type'), ids: [...text.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1])) };
}

describe('the run stream through the Gateway (GW7)', () => {
  it('passes the engine\'s stream on from the client\'s Last-Event-ID, for the run\'s owner', async () => {
    const w = await world();
    try {
      const session = await w.signIn('assaf');
      const runId = ((await w.call('/v1/runs', { method: 'POST', session, key: newKey(), body: startOf(w.base) })).body as { runId: string }).runId;
      await settled(w, runId);
      const total = w.engine.host.get(runId)?.state.seq ?? 0;
      const ctl = new AbortController();
      const got = await read(w, `/v1/runs/${runId}/stream`, session, { 'last-event-id': '2' }, (t) => t.includes(`id: ${String(total)}\n`), ctl);
      ctl.abort();
      expect(got.status).toBe(200);
      expect(got.type).toBe('text/event-stream; charset=utf-8');
      expect(got.ids).toEqual(Array.from({ length: total - 2 }, (_, i) => i + 3));
      expect((await w.call(`/v1/runs/${runId}/stream?after=x`, { session })).status).toBe(400);
    } finally {
      await w.close();
    }
  });

  it('ends the streams it passes on when it shuts down', async () => {
    const w = await world({ hold: true });
    const session = await w.signIn('assaf');
    const runId = ((await w.call('/v1/runs', { method: 'POST', session, key: newKey(), body: startOf(w.base) })).body as { runId: string }).runId;
    const r = await fetch(`${w.gw.url}/v1/runs/${runId}/stream`, { headers: { [CONTRACT_HEADER]: GATEWAY_CONTRACT, authorization: `Bearer ${session}` } });
    const reader = r.body?.getReader();
    if (reader === undefined) throw new Error('no body');
    // the stream is flowing once its first line has come through
    let text = '';
    while (!text.includes('id: 1\n')) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error('the stream ended before its first line');
      text += new TextDecoder().decode(chunk.value as Uint8Array);
    }
    await w.gw.close();
    // what the client holds ends: done, or cut off
    const end = await reader.read().then(
      async function rest(c): Promise<string> {
        return c.done ? 'ended' : reader.read().then(rest);
      },
      () => 'cut',
    );
    expect(['ended', 'cut']).toContain(end);
    await w.engine.close();
  });
});
