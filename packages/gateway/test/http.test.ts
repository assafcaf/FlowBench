import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { CONTRACT_HEADER, ENGINE_API_CONTRACT, GATEWAY_CONTRACT, GATEWAY_LIMITS, LIBRARY_CONTRACT, OAUTH_CALLBACK_PATH, REGISTRY_CONTRACT, fail, ok } from '@flowbench/contracts';
import { urlOf } from '@flowbench/service-node';
import { describe, expect, it } from 'vitest';
import { EngineClient, SIGN_IN_RETURNS_PER_MINUTE, signInPage, startGateway } from '../src/index.js';
import { ENGINE_TOKEN, TableRegistry, oauthProvider, reported, tmp, world } from './support.js';

/** A stand-in engine that answers every request with `answer`. */
async function fakeEngine(answer: (req: IncomingMessage, res: ServerResponse) => void): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer(answer);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: urlOf(server.address()),
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
}

describe('the Gateway over HTTP (GW1)', () => {
  it('answers the probes without a session, naming a dependency that is not ready', async () => {
    const registry = new TableRegistry();
    const w = await world({ registry });
    try {
      expect(await fetch(`${w.gw.url}/livez`).then((r) => r.status)).toBe(200);
      // ADR-0055: every answer names the contract it is in
      expect((await fetch(`${w.gw.url}/livez`)).headers.get('flowbench-contract')).toBe(GATEWAY_CONTRACT);
      expect(await (await fetch(`${w.gw.url}/readyz`)).json()).toEqual({ service: 'gateway', version: '0.1.0', ready: true, checks: [{ name: 'store', ok: true }, { name: 'engine', ok: true }, { name: 'registry', ok: true }], contracts: [GATEWAY_CONTRACT, REGISTRY_CONTRACT, LIBRARY_CONTRACT] });
      registry.readiness = ok({ service: 'registry', version: '0.1.0', ready: false, checks: [{ name: 'store', ok: false, reason: 'The Registry database is locked.' }] });
      const r = await fetch(`${w.gw.url}/readyz`);
      expect(r.status).toBe(503);
      expect(await r.json()).toMatchObject({ ready: false, checks: [{ name: 'store' }, { name: 'engine' }, { name: 'registry', ok: false, reason: 'The Registry is not ready: The Registry database is locked.' }] });
      registry.readiness = fail('unavailable', 'The Registry could not reach its database.');
      expect(await (await fetch(`${w.gw.url}/readyz`)).json()).toMatchObject({ checks: [{ name: 'store' }, { name: 'engine' }, { name: 'registry', ok: false, reason: 'The Registry could not reach its database.' }] });
      // a probe that throws is the Gateway's own bug: a 500, reported
      registry.ready = () => Promise.reject(new Error('boom'));
      expect((await fetch(`${w.gw.url}/readyz`)).status).toBe(500);
      expect(reported.splice(0).map((x) => x.what)).toEqual(['GET /readyz']);
    } finally {
      await w.close();
    }
  });

  it('names its own database on /readyz when it fails, and reports a sweep that fails', async () => {
    const timers: Array<() => void> = [];
    const w = await world({ timers });
    try {
      w.gw.store.close();
      const r = await fetch(`${w.gw.url}/readyz`);
      expect(r.status).toBe(503);
      expect(await r.json()).toMatchObject({ checks: [{ name: 'store', ok: false, reason: expect.stringContaining('The Gateway database failed') as string }, { name: 'engine' }, { name: 'registry' }] });
      for (const t of timers) t();
      expect(reported.splice(0).map((x) => x.what)).toEqual(['Could not forget ended sessions']);
    } finally {
      await w.close();
    }
  });

  it('refuses a missing or foreign contract, and says hello only to its own major', async () => {
    const w = await world();
    try {
      const none = await fetch(`${w.gw.url}/v1/me`);
      expect(none.status).toBe(400);
      expect(await none.json()).toMatchObject({ code: 'incompatible' });
      expect(await w.call('/v1/me', { headers: { [CONTRACT_HEADER]: 'gateway/2.0' } })).toMatchObject({ status: 400, body: { code: 'incompatible' } });
      expect(await w.call('/v1/hello', { method: 'POST', body: { service: 'gateway', contract: 'gateway/1.0', client: 'web' } })).toEqual({ status: 200, body: { ok: true, contract: GATEWAY_CONTRACT, capabilities: [] } });
      expect(await w.call('/v1/hello', { method: 'POST', body: { service: 'gateway', contract: 'gateway/2.0', client: 'web' } })).toMatchObject({ status: 400, body: { ok: false } });
      expect((await w.call('/v1/hello', { method: 'POST', body: { service: 'gateway' } })).status).toBe(400);
      expect((await w.call('/v1/hello')).status).toBe(405);
      const big = await fetch(`${w.gw.url}/v1/sign-in`, { method: 'POST', headers: { [CONTRACT_HEADER]: GATEWAY_CONTRACT }, body: 'x'.repeat(GATEWAY_LIMITS.bodyBytes + 1) });
      expect(big.status).toBe(413);
    } finally {
      await w.close();
    }
  });

  it('starts while the engine is down and says so on /readyz; refuses to start against another major', async () => {
    const down = await fakeEngine((_req, res) => {
      res.destroy();
    });
    await down.close();
    const registry = new TableRegistry();
    const cfg = (url: string) => ({ dataDir: tmp(), host: '127.0.0.1', port: 0, engineUrl: url, engineTokenFile: '/t', sessionMs: 60_000, shutdownMs: 1000 });
    const deps = { engineToken: ENGINE_TOKEN, registry, now: () => 0, secret: () => 's', uuid: () => 'u', every: () => () => undefined, report: (what: string, error: unknown) => reported.push({ what, error }) };
    const gw = await startGateway(cfg(down.url), deps);
    try {
      expect(reported.splice(0).map((r) => r.what)).toEqual(['The engine does not answer yet; the Gateway starts and reports it on /readyz']);
      const r = await (await fetch(`${gw.url}/readyz`)).json();
      expect(r).toMatchObject({ ready: false, checks: [{ name: 'store', ok: true }, { name: 'engine', ok: false, reason: expect.stringContaining('does not answer') as string }, { name: 'registry', ok: true }] });
    } finally {
      await gw.close();
      await gw.close();
    }
    const other = await fakeEngine((_req, res) => {
      res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: false, error: { code: 'incompatible', message: 'speaks engine-api/2.0', retryable: false } }));
    });
    try {
      await expect(startGateway(cfg(other.url), deps)).rejects.toThrow(/cannot be used/);
    } finally {
      await other.close();
    }
  });

  it('takes over a server already listening (listenOn): its URL is that server\'s port, and close frees it', async () => {
    const down = await fakeEngine((_req, res) => {
      res.destroy();
    });
    await down.close();
    const held = createServer();
    await new Promise<void>((resolve) => held.listen(0, '127.0.0.1', resolve));
    const address = held.address();
    const port = typeof address === 'object' && address !== null ? address.port : -1;
    // the configured port is not the one listened on: the held server's is
    const gw = await startGateway({ dataDir: tmp(), host: '127.0.0.1', port: 1, engineUrl: down.url, engineTokenFile: '/t', sessionMs: 60_000, shutdownMs: 1000 }, { engineToken: ENGINE_TOKEN, registry: new TableRegistry(), now: () => 0, secret: () => 's', uuid: () => 'u', every: () => () => undefined, report: (what: string, error: unknown) => reported.push({ what, error }), listenOn: held });
    reported.splice(0);
    try {
      expect(gw.url).toBe(`http://127.0.0.1:${String(port)}`);
      expect((await fetch(`${gw.url}/livez`)).status).toBe(200);
    } finally {
      await gw.close();
    }
    // the port is free again: a new server binds it
    const again = createServer();
    await new Promise<void>((resolve) => again.listen(port, '127.0.0.1', resolve));
    await new Promise<void>((resolve) => again.close(() => { resolve(); }));
  });
});

describe('the engine as the Gateway reaches it', () => {
  it('passes on which harness the engine\'s agent reads, to a signed-in person only (GW15)', async () => {
    const w = await world();
    try {
      expect((await w.call('/v1/engine/agent')).status).toBe(401);
      const s = await w.signIn('assaf');
      expect(await w.call('/v1/engine/agent', { session: s })).toEqual({ status: 200, body: { target: 'claude', harnesses: ['claude'] } });
      expect((await w.call('/v1/engine/agent', { session: s, method: 'POST', body: {} })).status).toBe(405);
    } finally {
      await w.close();
    }
  });

  it('passes the machine\'s readiness and setup on to a signed-in person, never a secret\'s value (GW18, ADR-0046)', async () => {
    const w = await world();
    try {
      expect((await w.call('/v1/engine/readiness', { method: 'POST', body: {} })).status).toBe(401);
      expect((await w.call('/v1/engine/setup')).status).toBe(401);
      const s = await w.signIn('assaf');
      expect(await w.call('/v1/engine/readiness', { session: s, method: 'POST', body: { secrets: ['JIRA_TOKEN'] } })).toMatchObject({
        status: 200,
        body: { harnesses: [{ harness: 'claude', command: 'agent', signIn: 'signed-in' }], secrets: [{ name: 'JIRA_TOKEN', present: false }], programs: [], servers: [] },
      });
      expect((await w.call('/v1/engine/readiness', { session: s, method: 'POST', body: { fresh: 1 } })).status).toBe(400);
      const put = await w.call('/v1/engine/setup/secrets/JIRA_TOKEN', { session: s, method: 'PUT', body: { value: 's3cret' } });
      expect(put).toEqual({ status: 200, body: { harnesses: [{ harness: 'claude', command: 'agent', args: [], from: 'environment' }], secrets: [{ name: 'JIRA_TOKEN', from: 'setup' }], capacity: expect.objectContaining({ from: 'derived', busy: 0, waiting: 0 }) as unknown } });
      expect(JSON.stringify(await w.call('/v1/engine/setup', { session: s }))).not.toContain('s3cret');
      // ADR-0061: the machine's steps at once, set and back to the worked-out number
      expect((await w.call('/v1/engine/setup/capacity', { method: 'PUT', body: { slots: 3 } })).status).toBe(401);
      expect((await w.call('/v1/engine/setup/capacity', { session: s, method: 'PUT', body: { slots: 3 } })).body).toMatchObject({ capacity: { slots: 3, from: 'setup' } });
      expect((await w.call('/v1/engine/setup/capacity', { session: s, method: 'PUT', body: { slots: 0 } })).status).toBe(400);
      expect((await w.call('/v1/engine/setup/capacity', { session: s, method: 'PUT', body: { slots: null } })).body).toMatchObject({ capacity: { from: 'derived' } });
      expect((await w.call('/v1/engine/readiness', { session: s, method: 'POST', body: { secrets: ['JIRA_TOKEN'] } })).body).toMatchObject({ secrets: [{ name: 'JIRA_TOKEN', present: true, from: 'setup' }] });
      expect((await w.call('/v1/engine/setup/harnesses/codex', { session: s, method: 'PUT', body: { command: 'codex-acp', args: [], env: {}, readiness: { command: 'codex', args: ['login', 'status'] } } })).body).toMatchObject({ harnesses: [{ harness: 'claude' }, { harness: 'codex', from: 'setup', readiness: { command: 'codex' } }] });
      expect(await w.call('/v1/engine/agent', { session: s })).toEqual({ status: 200, body: { target: 'claude', harnesses: ['claude', 'codex'] } });
      expect((await w.call('/v1/engine/setup/harnesses/codex', { session: s, method: 'DELETE' })).body).toMatchObject({ harnesses: [{ harness: 'claude' }] });
      expect((await w.call('/v1/engine/setup/secrets/JIRA_TOKEN', { session: s, method: 'DELETE' })).body).toMatchObject({ secrets: [] });
      expect((await w.call('/v1/engine/setup/secrets/bad-name', { session: s, method: 'PUT', body: { value: 'x' } })).status).toBe(400);
      expect((await w.call('/v1/engine/setup/secrets/X', { session: s, method: 'PUT', body: { value: '' } })).status).toBe(400);
      expect((await w.call('/v1/engine/setup/secrets/X', { session: s })).status).toBe(405);
    } finally {
      await w.close();
    }
  });

  it("takes a sign-in's return without a session, reads only its four fields, answers one fixed page and limits how often (ADR-0057 condition 2)", async () => {
    const w = await world();
    try {
      const back = (q: string, method = 'GET') => fetch(`${w.gw.url}${OAUTH_CALLBACK_PATH}?${q}`, { method, headers: { [CONTRACT_HEADER]: GATEWAY_CONTRACT } });
      // a state the engine did not make is refused, and the page says nothing of what it was sent
      const r = await back('state=forged-state&code=secret-code-123&extra=<script>');
      expect(r.status).toBe(400);
      expect(r.headers.get('cache-control')).toBe('no-store');
      expect(r.headers.get('referrer-policy')).toBe('no-referrer');
      expect(r.headers.get('content-security-policy')).toBe("default-src 'none'");
      const page = await r.text();
      expect(page).toBe(signInPage(false));
      expect(page).not.toMatch(/forged|secret-code|script/u);
      // no state at all is not even passed on
      expect((await back('code=x')).status).toBe(400);
      expect((await back('state=s', 'POST')).status).toBe(405);
      // a sign-in is a person's click: past the limit a minute, every return is refused
      for (let i = 2; i < SIGN_IN_RETURNS_PER_MINUTE; i++) await back('state=s');
      expect((await back('state=s')).status).toBe(429);
      w.clock.t += 60_000;
      expect((await back('state=s')).status).toBe(400);
    } finally {
      await w.close();
    }
  });

  it('starts and forgets a sign-in for a signed-in person only, and names a provider it cannot reach (ADR-0057)', async () => {
    const w = await world();
    try {
      const start = { server: 'tracker', def: { transport: 'http', url: 'https://mcp.tracker.example/mcp', headers: {} }, redirectUri: `http://127.0.0.1:5180${OAUTH_CALLBACK_PATH}` };
      expect((await w.call('/v1/engine/oauth/start', { method: 'POST', body: start })).status).toBe(401);
      const s = await w.signIn('assaf');
      // a callback anywhere but the loopback or https, or with a query, is refused before the engine sees it
      expect((await w.call('/v1/engine/oauth/start', { session: s, method: 'POST', body: { ...start, redirectUri: `http://evil.example${OAUTH_CALLBACK_PATH}` } })).status).toBe(400);
      expect((await w.call('/v1/engine/oauth/start', { session: s, method: 'POST', body: { ...start, redirectUri: `https://flowbench.example${OAUTH_CALLBACK_PATH}?x=1` } })).status).toBe(400);
      expect((await w.call('/v1/engine/oauth/start', { session: s, method: 'POST', body: { ...start, def: { transport: 'stdio', command: 'x', args: [], env: {} } } })).status).toBe(400);
      const down = await w.call('/v1/engine/oauth/start', { session: s, method: 'POST', body: start });
      expect(down).toMatchObject({ body: { code: 'refused', message: expect.stringContaining('no network in tests') as string } });
      expect(await w.call('/v1/engine/oauth/forget', { session: s, method: 'POST', body: { url: 'https://mcp.tracker.example/mcp' } })).toEqual({ status: 200, body: {} });
      expect((await w.call('/v1/engine/oauth/forget', { session: s })).status).toBe(405);
    } finally {
      await w.close();
    }
  });

  it('signs a server in end to end: the person starts it, the browser comes back without a session, and the machine says signed in (ADR-0057)', async () => {
    const w = await world({ signInFetch: oauthProvider() });
    try {
      const s = await w.signIn('assaf');
      const def = { transport: 'http', url: 'https://mcp.tracker.example/mcp', headers: {} };
      const started = await w.call('/v1/engine/oauth/start', { session: s, method: 'POST', body: { server: 'tracker', def, redirectUri: `http://127.0.0.1:5180${OAUTH_CALLBACK_PATH}` } });
      const state = new URL((started.body as { authorizationUrl: string }).authorizationUrl).searchParams.get('state') ?? '';
      const back = await fetch(`${w.gw.url}${OAUTH_CALLBACK_PATH}?state=${encodeURIComponent(state)}&code=good-code`, { headers: { [CONTRACT_HEADER]: GATEWAY_CONTRACT } });
      expect(back.status).toBe(200);
      expect(await back.text()).toBe(signInPage(true));
      const r = await w.call('/v1/engine/readiness', { session: s, method: 'POST', body: { tools: { servers: [{ server: 'tracker', def }], check: 'now' } } });
      expect(r.body).toMatchObject({ toolChecks: [{ server: 'tracker', state: 'reachable', signIn: { state: 'signed-in', issuer: 'mcp.tracker.example' } }] });
      expect(JSON.stringify(r.body)).not.toContain('access-1');
    } finally {
      await w.close();
    }
  });

  it('names an engine that answers outside engine-api, or refuses the service token, without blaming the person', async () => {
    let answer: (res: ServerResponse) => void = (res) => res.end();
    const e = await fakeEngine((_req, res) => {
      answer(res);
    });
    const client = new EngineClient(e.url, ENGINE_TOKEN);
    const json = (status: number, body: unknown) => (res: ServerResponse) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    try {
      answer = (res) => res.writeHead(200).end('not json');
      expect(await client.lookup(['r1'])).toMatchObject({ ok: false, error: { code: 'unavailable', message: expect.stringContaining('its answer is not JSON') as string } });
      expect(await client.hello()).toMatchObject({ ok: false, error: { message: expect.stringContaining(`hello with something ${ENGINE_API_CONTRACT} does not allow: its answer is not JSON`) as string } });
      answer = json(200, { runs: [{ nope: 1 }] });
      expect(await client.lookup(['r1'])).toMatchObject({ ok: false, error: { code: 'unavailable', message: expect.stringContaining('a lookup') as string } });
      expect(await client.lookup([])).toEqual({ ok: true, value: [] });
      answer = json(200, { nope: 1 });
      expect(await client.hello()).toMatchObject({ ok: false, error: { message: expect.stringContaining('hello') as string } });
      expect(await client.command({ id: 'i', type: 'stop', v: 1, at: '2026-12-02T10:00:00.000Z', by: { client: 'gateway', person: 'assaf' }, idempotencyKey: 'k', runId: 'r1', body: {} })).toMatchObject({ ok: false, error: { message: expect.stringContaining('a command') as string } });
      expect(await client.events('r1', 0, 10)).toMatchObject({ ok: false, error: { message: expect.stringContaining('an event page') as string } });
      answer = json(401, { code: 'refused', message: 'Sign in.', retryable: false, reason: 'token' });
      expect(await client.events('r1', 0, 10)).toMatchObject({ ok: false, error: { code: 'unavailable', message: expect.stringContaining('service token') as string } });
      // a 401 or 503 for another cause is the engine's own words, with its reason: never read as the token (ADR-0055)
      answer = json(503, { code: 'unavailable', message: 'FlowBench was set up for deployment 2.', retryable: false, reason: 'deployment' });
      expect(await client.events('r1', 0, 10)).toEqual({ ok: false, error: { code: 'unavailable', message: 'FlowBench was set up for deployment 2.', retryable: false, reason: 'deployment' } });
      answer = json(401, { code: 'refused', message: 'Not this run.', retryable: false });
      expect(await client.events('r1', 0, 10)).toEqual({ ok: false, error: { code: 'refused', message: 'Not this run.', retryable: false } });
      answer = json(404, { code: 'not_found', message: 'No run.', retryable: false, details: { run: 'r1' } });
      expect(await client.events('r1', 0, 10)).toEqual({ ok: false, error: { code: 'not_found', message: 'No run.', retryable: false, details: { run: 'r1' } } });
      expect(await client.stream('r1', 0, new AbortController().signal)).toMatchObject({ ok: false, error: { code: 'not_found' } });
      answer = json(500, { what: 'no' });
      expect(await client.events('r1', 0, 10)).toMatchObject({ ok: false, error: { code: 'unavailable', message: expect.stringContaining('HTTP 500') as string } });
      answer = (res) => res.writeHead(502).end('<html>');
      expect(await client.events('r1', 0, 10)).toMatchObject({ ok: false, error: { message: expect.stringContaining('HTTP 502') as string } });
      expect(await client.ready()).toEqual({ name: 'engine', ok: false, reason: `The engine at ${e.url} is not ready (HTTP 502).` });
      answer = json(200, { target: '' });
      expect(await client.agent()).toMatchObject({ ok: false, error: { code: 'unavailable', message: expect.stringContaining('its agent') as string } });
    } finally {
      await e.close();
    }
  });
});
