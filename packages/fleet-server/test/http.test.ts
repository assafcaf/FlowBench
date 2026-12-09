/**
 * Fleet's door (ADR-0064), over real HTTP: health without a token, 401 for an unknown token, the
 * contract before any route, 404/405, 403 for a known token on another client's route.
 */
import { createServer } from 'node:http';
import { CONTRACT_HEADER, FLEET_API_CONTRACT, NODE_LINK_CONTRACT, type Probe } from '@flowbench/contracts';
import { urlOf } from '@flowbench/service-node';
import { send } from '@flowbench/service-node';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startFleet, tokens, type ClosedRoute, type RunningFleet } from '../src/index.js';
import { FLEET_BODY_BYTES, fleetApi, helloRoute } from '../src/http.js';
import { ENGINE_TOKEN, GATEWAY_TOKEN, headers, helloBody, tmp } from './support.js';

const t = tokens(GATEWAY_TOKEN, ENGINE_TOKEN);
if (!t.ok) throw new Error(t.error.message);

const route = (path: string, clients: ClosedRoute['clients']): ClosedRoute => ({ method: 'GET', path, clients, handle: async (_req, res, client) => Promise.resolve(send(res, 200, { client })) });
const routes = [route('/v1/for-gateway', ['gateway']), route('/v1/for-engine', ['engine'])];

let fleet: RunningFleet;
const reports: string[] = [];

beforeEach(async () => {
  reports.length = 0;
  fleet = await startFleet({ dataDir: tmp(), host: '127.0.0.1', port: 0 }, { tokens: t.value, routes, build: { image: 'abc123' }, report: (what) => reports.push(what) });
});
afterEach(async () => {
  await fleet.close();
});

const hello = (token: string | undefined, client: string, contract?: string) => fetch(`${fleet.url}/v1/hello`, { method: 'POST', headers: headers(token, contract), body: helloBody(client) });
const body = async (r: Response): Promise<{ code?: string; message?: string; ok?: boolean; contract?: string; client?: string }> => (await r.json()) as never;
const OTHER_MAJOR = 'fleet-api/2.0';

describe('health', () => {
  it('answers /livez and /readyz without a token, naming fleet-api/1.2 and node-link/2.0, the store check and the build', async () => {
    const live = await fetch(`${fleet.url}/livez`);
    expect(live.status).toBe(200);
    expect(live.headers.get(CONTRACT_HEADER)).toBe(FLEET_API_CONTRACT);
    const ready = await fetch(`${fleet.url}/readyz`);
    expect(ready.status).toBe(200);
    const r = (await ready.json()) as { service: string; contracts: string[]; checks: { name: string; ok: boolean }[]; build: string };
    expect(r.service).toBe('fleet');
    expect(r.contracts).toEqual([FLEET_API_CONTRACT, NODE_LINK_CONTRACT]);
    expect(r.contracts).toEqual(['fleet-api/1.2', 'node-link/2.0']);
    expect(r.checks).toEqual([{ name: 'store', ok: true }]);
    expect(r.build).toBe('abc123');
  });
});

describe('the token', () => {
  it('refuses no token or an unknown token with 401, holding no token text', async () => {
    for (const token of [undefined, 'not-a-token', `${GATEWAY_TOKEN}x`, GATEWAY_TOKEN.slice(0, -1)]) {
      const r = await hello(token, 'gateway');
      expect(r.status).toBe(401);
      expect(r.headers.get(CONTRACT_HEADER)).toBe(FLEET_API_CONTRACT);
      const text = await r.text();
      expect(JSON.parse(text)).toMatchObject({ code: 'refused', message: 'Sign in: Fleet answers only the Gateway and the engine.' });
      expect(text).not.toContain(GATEWAY_TOKEN.slice(0, 10));
    }
  });

  it('lets each client say hello as itself', async () => {
    for (const [token, client] of [[GATEWAY_TOKEN, 'gateway'], [ENGINE_TOKEN, 'engine']] as const) {
      const r = await hello(token, client);
      expect(r.status).toBe(200);
      expect(await body(r)).toEqual({ ok: true, contract: FLEET_API_CONTRACT, capabilities: [] });
    }
  });

  it('refuses a hello as the other client with 403, naming the token\'s client and holding no token text', async () => {
    const g = await hello(GATEWAY_TOKEN, 'engine');
    expect(g.status).toBe(403);
    const gt = await g.text();
    expect(JSON.parse(gt)).toMatchObject({ code: 'refused', message: "This token is the Gateway's; it cannot say hello as the engine." });
    expect(gt).not.toContain(GATEWAY_TOKEN);
    expect(gt).not.toContain(ENGINE_TOKEN);
    const e = await hello(ENGINE_TOKEN, 'gateway');
    expect(e.status).toBe(403);
    const et = await e.text();
    expect(JSON.parse(et)).toMatchObject({ code: 'refused', message: "This token is the engine's; it cannot say hello as the Gateway." });
    expect(et).not.toContain(GATEWAY_TOKEN);
    expect(et).not.toContain(ENGINE_TOKEN);
    const s = await hello(ENGINE_TOKEN, 'web');
    expect(s.status).toBe(403);
    expect(await body(s)).toMatchObject({ message: 'This token is the engine\'s; it cannot say hello as "web".' });
  });

  it('answers a hello on another contract as incompatible', async () => {
    const r = await fetch(`${fleet.url}/v1/hello`, { method: 'POST', headers: headers(GATEWAY_TOKEN), body: helloBody('gateway', 'fleet-api/1.9') });
    expect(r.status).toBe(400);
    expect(await body(r)).toMatchObject({ ok: false, error: { code: 'incompatible' } });
    const bad = await fetch(`${fleet.url}/v1/hello`, { method: 'POST', headers: headers(GATEWAY_TOKEN), body: '{"service":1}' });
    expect(bad.status).toBe(400);
    expect(await body(bad)).toMatchObject({ code: 'invalid' });
  });
});

describe('door order', () => {
  it('asks for the token before the contract: an unknown token with another major is 401', async () => {
    expect((await hello('nobody', 'gateway', OTHER_MAJOR)).status).toBe(401);
  });

  it('refuses a missing contract header or another major as incompatible', async () => {
    const missing = await fetch(`${fleet.url}/v1/hello`, { method: 'POST', headers: headers(GATEWAY_TOKEN, null), body: helloBody('gateway') });
    expect(missing.status).toBe(400);
    expect(await body(missing)).toMatchObject({ code: 'incompatible', message: `Name your contract in the ${CONTRACT_HEADER} header; Fleet speaks ${FLEET_API_CONTRACT}.` });
    const other = await hello(ENGINE_TOKEN, 'engine', OTHER_MAJOR);
    expect(other.status).toBe(400);
    expect(await body(other)).toMatchObject({ code: 'incompatible', message: 'The engine speaks fleet-api 2, Fleet speaks 1: restart Fleet so both run the same FlowBench version.' });
  });

  it('names the major before looking up the route: an unknown path is incompatible, not 404', async () => {
    const r = await fetch(`${fleet.url}/v1/nothing`, { headers: headers(GATEWAY_TOKEN, OTHER_MAJOR) });
    expect(r.status).toBe(400);
    expect(await body(r)).toMatchObject({ code: 'incompatible' });
  });

  it('names the major before the route\'s clients: the other client\'s route is incompatible, not 403', async () => {
    const r = await fetch(`${fleet.url}/v1/for-engine`, { headers: headers(GATEWAY_TOKEN, OTHER_MAJOR) });
    expect(r.status).toBe(400);
    expect(await body(r)).toMatchObject({ code: 'incompatible' });
  });

  it('answers an unknown path with 404 and a wrong method with 405, each naming the contract', async () => {
    const nf = await fetch(`${fleet.url}/v1/nothing`, { headers: headers(GATEWAY_TOKEN) });
    expect(nf.status).toBe(404);
    expect(nf.headers.get(CONTRACT_HEADER)).toBe(FLEET_API_CONTRACT);
    expect(await body(nf)).toMatchObject({ code: 'not_found' });
    const wm = await fetch(`${fleet.url}/v1/hello`, { headers: headers(GATEWAY_TOKEN) });
    expect(wm.status).toBe(405);
    expect(wm.headers.get('allow')).toBe('POST');
    expect(wm.headers.get(CONTRACT_HEADER)).toBe(FLEET_API_CONTRACT);
  });
});

describe('the open route (ADR-0065, FL5)', () => {
  const enrol = (h: Record<string, string>) => fetch(`${fleet.url}/v1/enrol`, { method: 'POST', headers: h, body: '{}' });

  it('reads no token on POST /v1/enrol, but still names the contract', async () => {
    const ok = await enrol(headers(undefined));
    // past the door: the handler refuses the empty body, not the missing token
    expect(ok.status).toBe(400);
    expect(await body(ok)).toMatchObject({ code: 'invalid' });
    const missing = await enrol(headers(undefined, null));
    expect(missing.status).toBe(400);
    expect(await body(missing)).toMatchObject({ code: 'incompatible', message: `Name your contract in the ${CONTRACT_HEADER} header; Fleet speaks ${FLEET_API_CONTRACT}.` });
    const other = await enrol(headers(undefined, OTHER_MAJOR));
    expect(other.status).toBe(400);
    expect(await body(other)).toMatchObject({ code: 'incompatible', message: 'The node agent speaks fleet-api 2, Fleet speaks 1: restart Fleet so both run the same FlowBench version.' });
  });

  it('answers any other request without a token with 401, never 404: an unknown path, GET /v1/enrol, the Gateway\'s code route', async () => {
    const asked: [string, string][] = [['GET', '/v1/nothing'], ['POST', '/v1/nothing'], ['GET', '/v1/enrol'], ['POST', '/v1/enrol/code'], ['POST', '/v1/enrol/']];
    for (const [method, path] of asked) {
      const r = await fetch(`${fleet.url}${path}`, { method, headers: headers(undefined), ...(method === 'POST' ? { body: '{}' } : {}) });
      expect(r.status, `${method} ${path}`).toBe(401);
    }
  });

  it('keeps the code route for the Gateway: the engine\'s token is 403', async () => {
    const r = await fetch(`${fleet.url}/v1/enrol/code`, { method: 'POST', headers: headers(ENGINE_TOKEN), body: JSON.stringify({ name: 'x' }) });
    expect(r.status).toBe(403);
    expect(await body(r)).toMatchObject({ code: 'refused', message: "This route is for the Gateway; the engine's token cannot use it." });
  });

  it('answers a known token on the open path with another method as 405, naming POST', async () => {
    const r = await fetch(`${fleet.url}/v1/enrol`, { headers: headers(GATEWAY_TOKEN) });
    expect(r.status).toBe(405);
    expect(r.headers.get('allow')).toBe('POST');
  });
});

describe('each route answers its own clients', () => {
  it('refuses a known token on the other client\'s route with 403, naming whose route it is', async () => {
    const e = await fetch(`${fleet.url}/v1/for-gateway`, { headers: headers(ENGINE_TOKEN) });
    expect(e.status).toBe(403);
    expect(e.headers.get(CONTRACT_HEADER)).toBe(FLEET_API_CONTRACT);
    expect(await body(e)).toMatchObject({ code: 'refused', message: "This route is for the Gateway; the engine's token cannot use it." });
    const g = await fetch(`${fleet.url}/v1/for-engine`, { headers: headers(GATEWAY_TOKEN) });
    expect(g.status).toBe(403);
    expect(await body(g)).toMatchObject({ code: 'refused', message: "This route is for the engine; the Gateway's token cannot use it." });
  });

  it('answers the right token, telling the handler the client from the token', async () => {
    const g = await fetch(`${fleet.url}/v1/for-gateway`, { headers: headers(GATEWAY_TOKEN) });
    expect(g.status).toBe(200);
    expect(await body(g)).toEqual({ client: 'gateway' });
    const e = await fetch(`${fleet.url}/v1/for-engine`, { headers: headers(ENGINE_TOKEN) });
    expect(e.status).toBe(200);
    expect(await body(e)).toEqual({ client: 'engine' });
  });
});

describe('a failing handler', () => {
  it('answers 500, reported, and stays up', async () => {
    const broken: ClosedRoute = { method: 'GET', path: '/v1/broken', clients: ['gateway'], handle: () => Promise.reject(new Error('boom')) };
    const f = await startFleet({ dataDir: tmp(), host: '127.0.0.1', port: 0 }, { tokens: t.value, routes: [broken], report: (what) => reports.push(what) });
    try {
      const r = await fetch(`${f.url}/v1/broken`, { headers: headers(GATEWAY_TOKEN) });
      expect(r.status).toBe(500);
      expect(await body(r)).toMatchObject({ code: 'unavailable' });
      expect(reports).toEqual(['GET /v1/broken']);
      expect((await fetch(`${f.url}/livez`)).status).toBe(200);
      const ready = (await (await fetch(`${f.url}/readyz`)).json()) as { build?: string };
      expect(ready.build).toBeUndefined();
    } finally {
      await f.close();
    }
  });

  it('cuts the connection when the handler fails after it began answering', async () => {
    const half: ClosedRoute = { method: 'GET', path: '/v1/half', clients: ['engine'], handle: (_req, res) => { res.writeHead(200); res.write('{'); return Promise.reject(new Error('late')); } };
    const f = await startFleet({ dataDir: tmp(), host: '127.0.0.1', port: 0 }, { tokens: t.value, routes: [half], report: (what) => reports.push(what) });
    try {
      await expect(fetch(`${f.url}/v1/half`, { headers: headers(ENGINE_TOKEN) }).then((r) => r.text())).rejects.toThrow();
      expect(reports).toEqual(['GET /v1/half']);
    } finally {
      await f.close();
    }
  });
});

describe('readiness', () => {
  const serve = async (probes: () => Probe[]) => {
    const server = createServer(fleetApi({ tokens: t.value, routes: [helloRoute], probes, report: (what) => reports.push(what) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    return { url: urlOf(server.address()), close: () => new Promise<void>((r) => server.close(() => { r(); })) };
  };

  it('is 503 with the reason when a check fails', async () => {
    const s = await serve(() => [{ name: 'store', ok: false, reason: 'The Fleet database is closed.' }]);
    try {
      const r = await fetch(`${s.url}/readyz`);
      expect(r.status).toBe(503);
      expect(await r.json()).toMatchObject({ ready: false, checks: [{ name: 'store', ok: false, reason: 'The Fleet database is closed.' }] });
    } finally {
      await s.close();
    }
  });

  it('is a reported 500 when two checks share a name (its own bug, never an answer about the caller)', async () => {
    const s = await serve(() => [{ name: 'store', ok: true }, { name: 'store', ok: true }]);
    try {
      expect((await fetch(`${s.url}/readyz`)).status).toBe(500);
      expect(reports).toEqual(['GET /readyz']);
    } finally {
      await s.close();
    }
  });
});

describe('bounds', () => {
  it('refuses a body larger than its bound with 413', async () => {
    const r = await fetch(`${fleet.url}/v1/hello`, { method: 'POST', headers: headers(GATEWAY_TOKEN), body: 'x'.repeat(FLEET_BODY_BYTES + 1) });
    expect(r.status).toBe(413);
  });
});

describe('start', () => {
  it('fails when its port is taken, and leaves its store closed for the next start', async () => {
    const dir = tmp();
    const port = Number(new URL(fleet.url).port);
    await expect(startFleet({ dataDir: dir, host: '127.0.0.1', port }, { tokens: t.value, report: () => undefined })).rejects.toThrow(/EADDRINUSE/);
    const again = await startFleet({ dataDir: dir, host: '127.0.0.1', port: 0 }, { tokens: t.value, report: () => undefined });
    await again.close();
  });
});
