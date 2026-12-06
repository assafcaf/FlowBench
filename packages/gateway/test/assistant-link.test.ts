/**
 * What the Gateway does with an Assistant that answers badly, or not at all: it never passes on an
 * answer the contract does not allow, and it names the Assistant, not the person, as the cause.
 */
import { createServer, type Server } from 'node:http';
import { urlOf } from '@flowbench/service-node';
import { afterEach, describe, expect, it } from 'vitest';
import { AssistantLink } from '../src/assistant.js';
import { reported, world, type World } from './support.js';

const servers: Server[] = [];
const worlds: World[] = [];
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

/** An Assistant that answers each path as the table says. */
async function fake(): Promise<string> {
  const s = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    const json = (status: number, body: string): void => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(body);
    };
    if (path === '/readyz') { json(503, '{}'); return; }
    if (path === '/v1/profiles') { json(200, 'not json'); return; }
    if (path === '/v1/conversations') { json(200, '{"weird":1}'); return; }
    if (path === '/v1/conversations/c1') { json(418, '{"no":"shape"}'); return; }
    if (path === '/v1/conversations/c2') { json(409, '{"code":"conflict","message":"Busy.","retryable":false}'); return; }
    if (path === '/v1/conversations/c3/stream') { json(500, 'not json'); return; }
    if (path === '/v1/conversations/c4/stream') { json(500, '{"no":"shape"}'); return; }
    if (path === '/v1/conversations/c5/stream') { json(401, '{"code":"refused","message":"Bad token.","retryable":false}'); return; }
    if (path === '/v1/conversations/c6/stream') { json(409, '{"code":"conflict","message":"Busy.","retryable":false,"details":{"x":1}}'); return; }
    if (path === '/v1/conversations/c1/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.flushHeaders();
      // once the first frame is out, the link breaks mid-stream
      res.write(': following\n\n', () => {
        res.socket?.destroy();
      });
      return undefined;
    }
    json(404, '{"code":"not_found","message":"No.","retryable":false}');
  });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return urlOf(s.address());
}

async function gw(url: string): Promise<{ w: World; s: string }> {
  const w = await world({ gateway: { assistant: { url, tokenFile: '/unused' } }, assistantToken: 'token-of-thirty-two-characters-xx' });
  worlds.push(w);
  return { w, s: await w.signIn('assaf') };
}

describe('the Gateway\'s link to the Assistant', () => {
  it('refuses answers the contract does not allow, and passes a proven refusal on', async () => {
    const { w, s } = await gw(await fake());
    expect(await w.call('/v1/assistant/profiles', { session: s })).toMatchObject({ status: 503, body: { code: 'unavailable', message: expect.stringContaining('is not JSON') as unknown } });
    expect(await w.call('/v1/assistant/conversations', { session: s })).toMatchObject({ status: 503, body: { message: expect.stringContaining('GET /conversations') as unknown } });
    expect(await w.call('/v1/assistant/conversations/c1', { session: s })).toMatchObject({ status: 503, body: { message: expect.stringContaining('HTTP 418') as unknown } });
    expect(await w.call('/v1/assistant/conversations/c2', { session: s })).toEqual({ status: 409, body: { code: 'conflict', message: 'Busy.', retryable: false } });
    expect(await w.call('/v1/assistant/conversations/c1/turns', { session: s })).toMatchObject({ status: 405 });
    const ready = await fetch(`${w.gw.url}/readyz`);
    expect(ready.status).toBe(503);
    expect(await ready.json()).toMatchObject({ checks: expect.arrayContaining([expect.objectContaining({ name: 'assistant', ok: false }) as unknown]) as unknown });
  });

  it('a stream that breaks is reported and ended', async () => {
    const { w, s } = await gw(await fake());
    const r = await fetch(`${w.gw.url}/v1/assistant/conversations/c1/stream`, { headers: { authorization: `Bearer ${s}`, 'flowbench-contract': 'gateway/1.0' } });
    expect(r.status).toBe(200);
    await r.text().catch(() => '');
    // the Gateway notices the break when it reads on; wait for its report
    while (reported.length === 0) await new Promise<void>((resolve) => setImmediate(resolve));
    expect(reported.splice(0).map((x) => x.what)).toEqual(['A stream from the Assistant broke']);
  });

  it('an Assistant that does not answer is unavailable, named by its URL', async () => {
    const url = await fake();
    const s0 = servers.pop();
    s0?.closeAllConnections();
    await new Promise<void>((r) => s0?.close(() => { r(); }));
    const { w, s } = await gw(url);
    expect(await w.call('/v1/assistant/profiles', { session: s })).toMatchObject({ status: 503, body: { message: expect.stringContaining(`The Assistant at ${url} does not answer`) as unknown } });
    expect(await fetch(`${w.gw.url}/readyz`).then((r) => r.status)).toBe(503);
  });

  it('needs the Assistant\'s token when the configuration names an Assistant', async () => {
    await expect(world({ gateway: { assistant: { url: 'http://127.0.0.1:1', tokenFile: '/unused' } } })).rejects.toThrow(/no Assistant service token/);
  });

  it('opens a conversation\'s stream for the live stream, and names every refusal by whose it is', async () => {
    const url = await fake();
    const link = new AssistantLink(url, 'token', () => undefined, () => 'grant');
    const signal = new AbortController().signal;
    expect(await link.open('assaf', 'c3', 0, signal)).toMatchObject({ ok: false, error: { code: 'unavailable', message: expect.stringContaining('is not JSON') as unknown } });
    expect(await link.open('assaf', 'c4', 0, signal)).toMatchObject({ ok: false, error: { code: 'unavailable', message: expect.stringContaining('HTTP 500') as unknown } });
    expect(await link.open('assaf', 'c5', 0, signal)).toMatchObject({ ok: false, error: { code: 'unavailable', message: expect.stringContaining('service token') as unknown } });
    expect(await link.open('assaf', 'c6', 0, signal)).toEqual({ ok: false, error: { code: 'conflict', message: 'Busy.', retryable: false, details: { x: 1 } } });
    const up = await link.open('assaf', 'c1', 0, signal);
    expect(up.ok).toBe(true);
    if (up.ok) await up.value.body?.cancel();
    const down = new AssistantLink('http://127.0.0.1:1', 'token', () => undefined, () => 'grant');
    expect(await down.open('assaf', 'c1', 0, signal)).toMatchObject({ ok: false, error: { code: 'unavailable', message: expect.stringContaining('does not answer') as unknown } });
  });
});
