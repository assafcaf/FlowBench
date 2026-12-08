import { CONTRACT_HEADER, GATEWAY_CONTRACT, OAUTH_CALLBACK_PATH } from '@flowbench/contracts';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSecretFile } from '@flowbench/service-node';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { gatewayDoor, type DoorOptions } from '../src/door.js';

const AT = '2026-12-02T10:00:00.000Z';
const servers: Server[] = [];

async function listen(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<string> {
  const s = createServer(handler);
  servers.push(s);
  await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve));
  const a = s.address() as AddressInfo;
  return `http://127.0.0.1:${String(a.port)}`;
}

afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise<void>((resolve) => s.close(() => { resolve(); }));
  }
});

interface Seen {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: string;
}

/** A Gateway that signs in `token` (sessions s1, s2…) and answers `answer` for everything else. */
async function fakeGateway(answer: (s: Seen, res: ServerResponse) => void, opts: { token?: string; forget?: number } = {}): Promise<{ url: string; seen: Seen[]; signIns: () => number }> {
  const seen: Seen[] = [];
  let n = 0;
  const url = await listen((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (c: Buffer) => parts.push(c));
    req.on('end', () => {
      const s: Seen = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: Buffer.concat(parts).toString() };
      if (s.url === '/v1/sign-in') {
        const ok = (JSON.parse(s.body) as { token: string }).token === (opts.token ?? 't');
        n++;
        res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' });
        res.end(JSON.stringify(ok ? { session: `s${String(n)}`, person: 'ana', expiresAt: AT } : { code: 'refused', message: 'This access token was not issued by this Gateway.', retryable: false, reason: 'token' }));
        return;
      }
      seen.push(s);
      // the session the Gateway forgot: s1 after `forget` requests
      if (opts.forget !== undefined && seen.length > opts.forget && s.headers.authorization === 'Bearer s1') {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ code: 'refused', message: 'sign in', retryable: false, reason: 'session' }));
        return;
      }
      answer(s, res);
    });
  });
  return { url, seen, signIns: () => n };
}

async function door(gateway: string, extra: Partial<DoorOptions> = {}): Promise<{ url: string; reports: string[] }> {
  const reports: string[] = [];
  const d = gatewayDoor({ prefix: '/__flowbench/gateway', gateway, token: () => Promise.resolve('t'), report: (w) => reports.push(w), ...extra });
  const url = await listen((req, res) => {
    d(req, res, () => {
      res.writeHead(404);
      res.end('not the door');
    });
  });
  return { url, reports };
}

const web = { 'flowbench-client': 'web' };

describe('the web door (DOOR1–DOOR4)', () => {
  it('DOOR1: signs in once, passes method, path, query, body and the contract headers with the session', async () => {
    const g = await fakeGateway((_, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"runId":"r","seq":1}');
    });
    const d = await door(g.url);
    const r = await fetch(`${d.url}/__flowbench/gateway/v1/runs/r/commands?x=1`, { method: 'POST', headers: { ...web, 'content-type': 'application/json', 'idempotency-key': 'k1', authorization: 'Bearer stolen', cookie: 'c=1' }, body: '{"type":"stop","body":{}}' });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ runId: 'r', seq: 1 });
    await fetch(`${d.url}/__flowbench/gateway/v1/me`, { headers: web });
    expect(g.signIns()).toBe(1);
    const s = g.seen[0];
    expect(s?.method).toBe('POST');
    expect(s?.url).toBe('/v1/runs/r/commands?x=1');
    expect(s?.body).toBe('{"type":"stop","body":{}}');
    expect(s?.headers['authorization']).toBe('Bearer s1');
    expect(s?.headers['flowbench-contract']).toBe(GATEWAY_CONTRACT);
    expect(s?.headers['idempotency-key']).toBe('k1');
    expect(s?.headers['flowbench-client']).toBe('web');
    expect(s?.headers['cookie']).toBeUndefined();
  });

  it('DOOR1: a session the Gateway forgot is replaced once by signing in again', async () => {
    const g = await fakeGateway(
      (_, res) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{}');
      },
      { forget: 1 },
    );
    const d = await door(g.url);
    expect((await fetch(`${d.url}/__flowbench/gateway/v1/me`, { headers: web })).status).toBe(200);
    expect((await fetch(`${d.url}/__flowbench/gateway/v1/me`, { headers: web })).status).toBe(200);
    expect(g.seen.map((s) => s.headers['authorization'])).toEqual(['Bearer s1', 'Bearer s1', 'Bearer s2']);
    expect(g.signIns()).toBe(2);
  });

  it('DOOR1: passes a run stream as it comes, and ends it when the browser leaves', async () => {
    let ended!: () => void;
    const left = new Promise<void>((resolve) => (ended = resolve));
    const g = await fakeGateway((_, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('id: 1\nevent: engine\ndata: {}\n\n');
      res.on('close', () => { ended(); });
    });
    const d = await door(g.url);
    const ctl = new AbortController();
    const r = await fetch(`${d.url}/__flowbench/gateway/v1/runs/r/stream`, { headers: { ...web, 'last-event-id': '0' }, signal: ctl.signal });
    expect(r.headers.get('content-type')).toBe('text/event-stream');
    const reader = r.body?.getReader();
    const first: unknown = (await reader?.read())?.value;
    expect(first instanceof Uint8Array ? new TextDecoder().decode(first) : '').toContain('event: engine');
    expect(g.seen[0]?.headers['last-event-id']).toBe('0');
    ctl.abort();
    await left;
  });

  it('DOOR2: a body over the bound is refused; an answer with no body passes as it is', async () => {
    const g = await fakeGateway((_, res) => {
      res.writeHead(204);
      res.end();
    });
    const d = await door(g.url);
    expect((await fetch(`${d.url}/__flowbench/gateway/v1/registry`, { method: 'POST', headers: web, body: 'x'.repeat(1024 * 1024 + 1) })).status).toBe(413);
    const r = await fetch(`${d.url}/__flowbench/gateway/v1/me`, { headers: web });
    expect(r.status).toBe(204);
    expect(r.headers.get('content-type')).toContain('application/json');
  });

  it('DOOR3: only the page’s own scripts: a client header and the same origin', async () => {
    const g = await fakeGateway((_, res) => {
      res.end('{}');
    });
    const d = await door(g.url);
    expect((await fetch(`${d.url}/__flowbench/gateway/v1/me`)).status).toBe(403);
    expect((await fetch(`${d.url}/__flowbench/gateway/v1/me`, { headers: { ...web, origin: 'https://evil.example' } })).status).toBe(403);
    expect((await fetch(`${d.url}/__flowbench/gateway/v1/me`, { headers: { ...web, origin: 'not a url' } })).status).toBe(403);
    expect((await fetch(`${d.url}/__flowbench/gateway/v1/me`, { headers: { ...web, origin: d.url } })).status).toBe(200);
    expect(g.seen).toHaveLength(1);
  });

  it("ADR-0057: a sign-in's return needs no client header and no session; only its four fields go on, and the page comes back as the Gateway made it", async () => {
    const g = await fakeGateway((_, res) => {
      res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<p>did not finish</p>');
    });
    const d = await door(g.url);
    const r = await fetch(`${d.url}/__flowbench/gateway${OAUTH_CALLBACK_PATH}?state=s1&code=c1&iss=https%3A%2F%2Fauth.example&error=x&session=steal&next=https://evil.example`);
    expect(r.status).toBe(400);
    expect(await r.text()).toBe('<p>did not finish</p>');
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.headers.get('referrer-policy')).toBe('no-referrer');
    expect(g.seen).toEqual([expect.objectContaining({ method: 'GET', url: `${OAUTH_CALLBACK_PATH}?code=c1&state=s1&iss=https%3A%2F%2Fauth.example&error=x` })]);
    expect(g.seen[0]?.headers['authorization']).toBeUndefined();
    expect(g.seen[0]?.headers[CONTRACT_HEADER]).toBe(GATEWAY_CONTRACT);
    // any other method on that path is the door's usual business: refused without the client header
    expect((await fetch(`${d.url}/__flowbench/gateway${OAUTH_CALLBACK_PATH}`, { method: 'POST' })).status).toBe(403);
  });

  it('DOOR4: what is not under the prefix goes on; a Gateway that cannot be reached, or a token it refuses, is a 503 that says why', async () => {
    const g = await fakeGateway(() => undefined, { token: 'other' });
    const d = await door(g.url);
    expect(await (await fetch(`${d.url}/__flowbench/gatewayx`)).text()).toBe('not the door');
    const r = await fetch(`${d.url}/__flowbench/gateway/v1/me`, { headers: web });
    expect(r.status).toBe(503);
    expect(((await r.json()) as { message: string }).message).toBe(`FlowBench's Gateway cannot be reached: This access token was not issued by this Gateway. Issue a new one: npm run token -w @flowbench/gateway -- create <person>.`);
    expect(d.reports).toHaveLength(1);

    const down = await door('http://127.0.0.1:9');
    expect((await fetch(`${down.url}/__flowbench/gateway`, { headers: web })).status).toBe(503);

    const bad = await fakeGateway(() => undefined);
    const garbled = await door(bad.url, {
      fetch: (url, init) => (url.endsWith('/v1/sign-in') ? Promise.resolve(new Response('{"session":1}', { status: 200 })) : fetch(url, init)),
    });
    const b = await fetch(`${garbled.url}/__flowbench/gateway/v1/me`, { headers: web });
    expect(((await b.json()) as { message: string }).message).toMatch(/outside gateway/);
  });

  it('DOOR1: explains a refusal from the reason the Gateway gives, never from the status (ADR-0055)', async () => {
    // a Gateway under another deployment setup refuses everything, sign-in too: its words, no token advice
    const setup = { code: 'unavailable', message: 'FlowBench was set up for deployment 2; this service knows 1.', retryable: false, reason: 'deployment' };
    const old = await door('http://gw', { fetch: () => Promise.resolve(Response.json(setup, { status: 503 })) });
    const r = await fetch(`${old.url}/__flowbench/gateway/v1/me`, { headers: web });
    expect(((await r.json()) as { message: string }).message).toBe(`FlowBench's Gateway cannot be reached: ${setup.message}`);
    // a sign-in answer with no refusal in the contract's shape is named as such
    const odd = await door('http://gw', { fetch: () => Promise.resolve(new Response('busy', { status: 401 })) });
    expect(((await (await fetch(`${odd.url}/__flowbench/gateway/v1/me`, { headers: web })).json()) as { message: string }).message).toMatch(/answered sign-in with HTTP 401 and no reason/);
    // a 401 for another cause than the session is passed on as said: no second sign-in
    let signIns = 0;
    const other = await door('http://gw', {
      fetch: (url) => {
        if (url.endsWith('/v1/sign-in')) {
          signIns++;
          return Promise.resolve(Response.json({ session: 's1', person: 'ana', expiresAt: AT }));
        }
        return Promise.resolve(Response.json({ code: 'refused', message: 'Not yours.', retryable: false }, { status: 401 }));
      },
    });
    const o = await fetch(`${other.url}/__flowbench/gateway/v1/runs/r`, { headers: web });
    expect(o.status).toBe(401);
    expect(await o.json()).toEqual({ code: 'refused', message: 'Not yours.', retryable: false });
    expect(signIns).toBe(1);
  });

  it('DOOR4: a Gateway that breaks a stream midway cuts the browser’s too; a failed sign-in is tried again next time', async () => {
    const g = await fakeGateway((_, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: x\n\n');
      setImmediate(() => res.destroy());
    });
    const d = await door(g.url);
    const r = await fetch(`${d.url}/__flowbench/gateway/v1/runs/r/stream`, { headers: web });
    await expect(r.text()).rejects.toThrow();

    let tries = 0;
    const flaky = await fakeGateway((_, res) => {
      res.end('{}');
    });
    const f = await door(flaky.url, {
      token: () => {
        tries++;
        return tries === 1 ? Promise.reject(new Error('no file')) : Promise.resolve('t');
      },
    });
    expect((await fetch(`${f.url}/__flowbench/gateway/v1/me`, { headers: web })).status).toBe(503);
    expect((await fetch(`${f.url}/__flowbench/gateway/v1/me`, { headers: web })).status).toBe(200);
  });

  it('DOOR4: a body that is not bytes cuts the browser’s answer', async () => {
    const signIn = (url: string): Promise<Response> | undefined => (url.endsWith('/v1/sign-in') ? Promise.resolve(Response.json({ session: 's1', person: 'ana', expiresAt: AT })) : undefined);
    const text = await door('http://gw', {
      fetch: (url) =>
        signIn(url) ??
        Promise.resolve(
          new Response(
            new ReadableStream<unknown>({
              start(c) {
                c.enqueue('not bytes');
                c.close();
              },
            }) as ReadableStream<Uint8Array>,
            { status: 200, headers: { 'content-type': 'text/event-stream' } },
          ),
        ),
    });
    // the head may not have left yet: either the answer or its body fails
    await expect(fetch(`${text.url}/__flowbench/gateway/v1/runs/r/stream`, { headers: web }).then((s) => s.text())).rejects.toThrow();
    expect(text.reports).toHaveLength(1);
  });

  it('APP5: a request before the token file is written (the web server starts before the Gateway) is a 503 that says so; the next one, after, signs in', async () => {
    const g = await fakeGateway((_s, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"person":"ana"}');
    });
    const dir = mkdtempSync(join(tmpdir(), 'fb-door-'));
    try {
      const file = join(dir, 'web.token');
      const d = await door(g.url, { token: () => readSecretFile(file, process.platform !== 'win32') });
      const before = await fetch(`${d.url}/__flowbench/gateway/v1/me`, { headers: web });
      expect(before.status).toBe(503);
      expect(((await before.json()) as { message: string }).message).toMatch(/web\.token does not exist/);
      writeFileSync(file, 't\n', { mode: 0o600 });
      const after = await fetch(`${d.url}/__flowbench/gateway/v1/me`, { headers: web });
      expect([after.status, await after.json()]).toEqual([200, { person: 'ana' }]);
      expect(g.signIns()).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
