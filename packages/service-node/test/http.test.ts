import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fail } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { ANSWERED, bearer, digest, error, header, query, readBody, sameSecret, send, urlOf, wrongMethod, type Answered } from '../src/index.js';

const LIMIT = 64;

/** A server whose one handler echoes what the door read, so each helper is proven over a real socket. */
async function serve(handle: (req: IncomingMessage, res: ServerResponse) => Promise<Answered>): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    void handle(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${String(port)}`,
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  };
}

describe('the HTTP door', () => {
  it('reads a JSON body within its bound, and answers a large or broken one itself', async () => {
    const s = await serve(async (req, res) => {
      const b = await readBody(req, res, LIMIT);
      return b === ANSWERED ? b : send(res, 200, { got: b.json, h: header(req, 'x-one') ?? null, q: query(new URL(req.url ?? '/', 'http://x')) });
    });
    try {
      const ok = await fetch(`${s.url}/p?a=1`, { method: 'POST', headers: { 'x-one': 'v' }, body: '{"k":[1]}' });
      expect(ok.status).toBe(200);
      expect(ok.headers.get('cache-control')).toBe('no-store');
      expect(await ok.json()).toEqual({ got: { k: [1] }, h: 'v', q: { a: '1' } });
      const declared = await fetch(s.url, { method: 'POST', body: 'x'.repeat(LIMIT + 1) });
      expect(declared.status).toBe(413);
      // a body that does not say its length is counted as it arrives
      const streamed = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode('x'.repeat(LIMIT)));
          c.enqueue(new TextEncoder().encode('x'));
          c.close();
        },
      });
      const chunked = await fetch(s.url, { method: 'POST', body: streamed, duplex: 'half' });
      expect(chunked.status).toBe(413);
      expect(await (await fetch(s.url, { method: 'POST', body: '{' })).json()).toEqual({ code: 'invalid', message: 'The body is not JSON.', retryable: false });
    } finally {
      await s.close();
    }
  });

  it('answers a wrong method naming the right one, and an error at its code\'s status', async () => {
    const s = await serve((req, res) => Promise.resolve(req.url === '/m' ? wrongMethod(res, 'POST') : error(res, fail('not_found', 'Nothing here.').error)));
    try {
      const m = await fetch(`${s.url}/m`);
      expect(m.status).toBe(405);
      expect(m.headers.get('allow')).toBe('POST');
      expect((await fetch(`${s.url}/e`)).status).toBe(404);
    } finally {
      await s.close();
    }
  });

  it('names where a server listens, and refuses an address that is not TCP', () => {
    expect(urlOf({ address: '::1', family: 'IPv6', port: 1 })).toBe('http://[::1]:1');
    expect(urlOf({ address: '127.0.0.1', family: 'IPv4', port: 2 })).toBe('http://127.0.0.1:2');
    expect(() => urlOf('/tmp/pipe')).toThrow('not listening on a TCP port');
    expect(() => urlOf(null)).toThrow('not listening on a TCP port');
  });

  it('takes a bearer token and compares it in constant time by its digest', async () => {
    const want = digest('the-token');
    const s = await serve((req, res) => Promise.resolve(send(res, 200, { given: bearer(req), same: sameSecret(bearer(req), want) })));
    try {
      expect(await (await fetch(s.url, { headers: { authorization: 'Bearer the-token' } })).json()).toEqual({ given: 'the-token', same: true });
      expect(await (await fetch(s.url, { headers: { authorization: 'Basic the-token' } })).json()).toEqual({ given: '', same: false });
      expect(await (await fetch(s.url)).json()).toEqual({ given: '', same: false });
    } finally {
      await s.close();
    }
  });
});
