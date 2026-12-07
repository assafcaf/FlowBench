/**
 * ADR-0057: the engine's OAuth sign-in to a remote tool server, against a provider this test
 * answers (discovery, registration, the token endpoint), through the MCP SDK's own helpers.
 * Condition 6: a refused `state`, a wrong `iss` and an expired token each leave the server
 * needing a sign-in; condition 3: no token appears in what the sign-ins report.
 */
import { createHash } from 'node:crypto';
import type { McpServer } from '@agentclientprotocol/sdk';
import type { PlanServer } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { PENDING_MAX, REFRESH_BEFORE_MS, SIGN_IN_PENDING_MS, SignInRefused, SignIns, ownsAuthorization, serverAddress, type KeptToken, type SignInEvent, type SignInStore } from '../src/index.js';

const SERVER = 'https://mcp.tracker.example/mcp';
const AS = 'https://auth.tracker.example';
const REDIRECT = 'http://127.0.0.1:5180/__flowbench/gateway/v1/engine/oauth/callback';
const def: PlanServer = { transport: 'http', url: SERVER, headers: {} };

/** A store in memory, as the engine's setup store keeps them. */
function memoryStore(): SignInStore & { tokens: Map<string, KeptToken>; clients: Map<string, string> } {
  const tokens = new Map<string, KeptToken>();
  const clients = new Map<string, string>();
  return {
    tokens,
    clients,
    client: (issuer, redirectUri) => clients.get(`${issuer} ${redirectUri}`),
    putClient: (issuer, redirectUri, c) => clients.set(`${issuer} ${redirectUri}`, c),
    token: (url) => tokens.get(url),
    putToken: (t) => tokens.set(t.url, t),
    forgetToken: (url) => tokens.delete(url),
  };
}

interface Provider {
  fetchFn: (url: string | URL, init?: RequestInit) => Promise<Response>;
  registered: number;
  /** The PKCE challenge of the last authorization URL started. */
  challenge?: string | undefined;
  /** What the token endpoint was last sent. */
  sent?: URLSearchParams;
  /** Whether refresh fails. */
  refreshFails: boolean;
  s256: boolean;
  registration: boolean;
  /** Whether the tool server publishes its protected-resource metadata; without it the authorization server is at its own host (the SDK's fallback). */
  prm: boolean;
  registerFails: boolean;
  /** Tokens with no refresh token and no lifetime. */
  bare: boolean;
  /** The issuer the authorization server names now. */
  issuer: string;
  /** Whether the authorization server says it sends `iss` (RFC 9207). */
  sendsIss: boolean;
  issued: number;
}

/** The tool server's protected-resource metadata and its authorization server, as fetch answers them. */
type Knobs = Partial<Pick<Provider, 's256' | 'registration' | 'sendsIss' | 'prm' | 'registerFails' | 'bare'>>;

function provider(o: Knobs = {}): Provider {
  const p: Provider = { registered: 0, refreshFails: false, s256: o.s256 ?? true, registration: o.registration ?? true, sendsIss: o.sendsIss ?? true, prm: o.prm ?? true, registerFails: o.registerFails ?? false, bare: o.bare ?? false, issuer: AS, issued: 0, fetchFn: () => Promise.reject(new Error('unset')) };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  p.fetchFn = (input, init) => Promise.resolve(answer(new URL(String(input)), init));
  const answer = (u: URL, init: RequestInit | undefined): Response => {
    const sent = init?.body;
    const body = sent instanceof URLSearchParams ? sent.toString() : typeof sent === 'string' ? sent : '';
    if (u.pathname.startsWith('/.well-known/oauth-protected-resource') && u.host === new URL(SERVER).host && p.prm) return json({ resource: SERVER, authorization_servers: [AS], scopes_supported: ['read', 'write'] });
    // without protected-resource metadata the SDK looks for the authorization server at the server's own origin
    const at = p.prm ? AS : new URL(SERVER).origin;
    if (u.origin === at && u.pathname.startsWith('/.well-known/oauth-authorization-server'))
      return json({
        issuer: p.prm ? p.issuer : at,
        authorization_endpoint: `${at}/authorize`,
        token_endpoint: `${at}/token`,
        ...(p.registration ? { registration_endpoint: `${at}/register` } : {}),
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: p.s256 ? ['S256'] : ['plain'],
        ...(p.sendsIss ? { authorization_response_iss_parameter_supported: true } : {}),
      });
    if (u.href === `${at}/register` && init?.method === 'POST') {
      if (p.registerFails) return json({ error: 'invalid_client_metadata' }, 400);
      p.registered += 1;
      const asked = JSON.parse(body) as { redirect_uris: string[] };
      return json({ client_id: `client-${String(p.registered)}`, redirect_uris: asked.redirect_uris, token_endpoint_auth_method: 'none' }, 201);
    }
    if (u.href === `${at}/token` && init?.method === 'POST') {
      const sent = new URLSearchParams(body);
      p.sent = sent;
      if (sent.get('grant_type') === 'authorization_code') {
        const verifier = sent.get('code_verifier') ?? '';
        const ok = sent.get('code') === 'good-code' && createHash('sha256').update(verifier).digest('base64url') === p.challenge;
        if (!ok) return json({ error: 'invalid_grant' }, 400);
        p.issued += 1;
        return json(p.bare ? { access_token: `access-${String(p.issued)}`, token_type: 'Bearer' } : { access_token: `access-${String(p.issued)}`, refresh_token: 'refresh-1', expires_in: 3600, token_type: 'Bearer' });
      }
      if (sent.get('grant_type') === 'refresh_token') {
        if (p.refreshFails || sent.get('refresh_token') !== 'refresh-1') return json({ error: 'invalid_grant' }, 400);
        p.issued += 1;
        return json({ access_token: `access-${String(p.issued)}`, expires_in: 3600, token_type: 'Bearer' });
      }
    }
    return new Response('not here', { status: 404 });
  };
  return p;
}

function world(o: Knobs = {}) {
  const store = memoryStore();
  const p = provider(o);
  const events: SignInEvent[] = [];
  let now = Date.parse('2026-12-07T10:00:00Z');
  let n = 0;
  const signIns = new SignIns({ store, now: () => now, event: (e) => events.push(e), fetchFn: p.fetchFn, state: () => `state-${String(++n)}` });
  /** Starts a sign-in and reads its URL as the person's browser would. */
  const start = async (d: PlanServer = def) => {
    const url = new URL(await signIns.start('tracker', d, REDIRECT));
    p.challenge = url.searchParams.get('code_challenge') ?? undefined;
    return url;
  };
  return { store, p, events, signIns, start, tick: (ms: number) => (now += ms), now: () => now };
}

const httpSpec = (url = SERVER, headers: Array<{ name: string; value: string }> = []): McpServer => ({ type: 'http', name: 'tracker', url, headers });

describe('a tool server signs in with OAuth through the person\'s browser (ADR-0057)', () => {
  it('discovers, registers once, sends PKCE S256 with the resource, and keeps the token only for the server\'s address', async () => {
    const w = world();
    const url = await w.start();
    expect(url.origin + url.pathname).toBe(`${AS}/authorize`);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ response_type: 'code', client_id: 'client-1', code_challenge_method: 'S256', state: 'state-1', redirect_uri: REDIRECT, resource: SERVER, scope: 'read write' });
    expect(await w.signIns.finish({ state: 'state-1', code: 'good-code', iss: AS })).toEqual({ server: 'tracker', url: SERVER });
    // the code exchange carried the verifier and the resource (RFC 8707)
    expect(w.p.sent?.get('resource')).toBe(SERVER);
    expect(w.signIns.view(def, false)).toEqual({ state: 'signed-in', issuer: 'auth.tracker.example', until: new Date(w.now() + 3600_000).toISOString() });
    // given to that address only, in the Authorization header
    expect(await w.signIns.withToken(httpSpec())).toEqual(httpSpec(SERVER, [{ name: 'Authorization', value: 'Bearer access-1' }]));
    expect(await w.signIns.withToken(httpSpec('https://other.example/mcp'))).toEqual(httpSpec('https://other.example/mcp'));
    // condition 4: a definition's own Authorization header is never replaced
    const own = httpSpec(SERVER, [{ name: 'authorization', value: 'Bearer mine' }]);
    expect(await w.signIns.withToken(own)).toEqual(own);
    // a second sign-in reuses the registration: registering again would orphan the first grant
    await w.start();
    expect(w.p.registered).toBe(1);
    expect(w.signIns.forget(SERVER)).toBe(true);
    expect(w.signIns.forget(SERVER)).toBe(false);
    expect(await w.signIns.withToken(httpSpec())).toEqual(httpSpec());
    expect(w.events.map((e) => e.kind)).toEqual(['started', 'finished', 'started', 'forgotten']);
  });

  it('refuses a state it did not make, one already used, one that waited too long, a wrong or missing iss, and a refusal, and keeps no token (condition 2, 6)', async () => {
    const w = world();
    await w.start();
    await expect(w.signIns.finish({ state: 'forged', code: 'good-code', iss: AS })).rejects.toThrow(SignInRefused);
    // a wrong iss: refused before the code goes anywhere, and the state is spent
    await expect(w.signIns.finish({ state: 'state-1', code: 'good-code', iss: 'https://evil.example' })).rejects.toThrow('came back from another server');
    expect(w.p.sent).toBeUndefined();
    await expect(w.signIns.finish({ state: 'state-1', code: 'good-code', iss: AS })).rejects.toThrow('did not start this sign-in, or it was already used');
    // no iss, where the issuer says it sends one
    await w.start();
    await expect(w.signIns.finish({ state: 'state-2', code: 'good-code' })).rejects.toThrow('came back from another server');
    await w.start();
    w.tick(SIGN_IN_PENDING_MS + 1);
    await expect(w.signIns.finish({ state: 'state-3', code: 'good-code', iss: AS })).rejects.toThrow('waited too long');
    await w.start();
    await expect(w.signIns.finish({ state: 'state-4', error: 'access_denied', iss: AS })).rejects.toThrow('not completed (access_denied)');
    await w.start();
    await expect(w.signIns.finish({ state: 'state-5', iss: AS })).rejects.toThrow('without a code');
    await w.start();
    await expect(w.signIns.finish({ state: 'state-6', code: 'bad-code', iss: AS })).rejects.toThrow('refused the sign-in');
    expect(w.store.tokens.size).toBe(0);
    // each leaves the server needing a sign-in, offered again
    expect(w.signIns.view(def, true)).toEqual({ state: 'offered' });
    expect(w.events.filter((e) => e.kind === 'refused')).toHaveLength(8);
    // where the issuer does not say it sends iss, none is needed
    const quiet = world({ sendsIss: false });
    await quiet.start();
    await expect(quiet.signIns.finish({ state: 'state-1', code: 'good-code' })).resolves.toEqual({ server: 'tracker', url: SERVER });
  });

  it('refreshes a token near its expiry, and lapses one it cannot refresh or that expired without a refresh token (condition 6)', async () => {
    const w = world();
    await w.start();
    await w.signIns.finish({ state: 'state-1', code: 'good-code', iss: AS });
    expect(await w.signIns.token(SERVER)).toBe('access-1');
    w.tick(3600_000 - REFRESH_BEFORE_MS + 1);
    expect(await w.signIns.token(SERVER)).toBe('access-2');
    // the old refresh token is kept where the server issued no new one
    expect(w.store.tokens.get(SERVER)?.refresh).toBe('refresh-1');
    w.tick(3600_000);
    w.p.refreshFails = true;
    expect(await w.signIns.token(SERVER)).toBeUndefined();
    expect(w.signIns.view(def, true)).toEqual({ state: 'lapsed', issuer: 'auth.tracker.example' });
    expect(await w.signIns.withToken(httpSpec())).toEqual(httpSpec());
    // expired, no refresh token: lapsed too, and given to no server
    const v = world();
    v.store.putToken({ url: SERVER, issuer: AS, redirectUri: REDIRECT, access: 'old-access', expiresAt: v.now() - 1 });
    expect(await v.signIns.token(SERVER)).toBeUndefined();
    expect(v.store.tokens.get(SERVER)?.lapsed).toBe(true);
    // not yet expired, no refresh token: still given until it expires
    v.store.putToken({ url: SERVER, issuer: AS, redirectUri: REDIRECT, access: 'short', expiresAt: v.now() + 1000 });
    expect(await v.signIns.token(SERVER)).toBe('short');
    // a refresh token whose client is no longer kept lapses
    v.store.putToken({ url: SERVER, issuer: AS, redirectUri: REDIRECT, access: 'x', refresh: 'refresh-1', expiresAt: v.now() + 1000 });
    expect(await v.signIns.token(SERVER)).toBeUndefined();
    expect(w.events.map((e) => e.kind)).toEqual(['started', 'finished', 'refreshed', 'lapsed']);
  });

  it('starts only where it is safe: not a local server, not over a plugin\'s own header, only with S256, and says how to register where it cannot', async () => {
    const w = world();
    await expect(w.signIns.start('local', { transport: 'stdio', command: 'x', args: [], env: {} }, REDIRECT)).rejects.toThrow('reads its credentials from its environment');
    await expect(w.signIns.start('tracker', { ...def, headers: { Authorization: 'Bearer ${TOKEN}' } }, REDIRECT)).rejects.toThrow('sets its own Authorization header');
    expect(ownsAuthorization({ ...def, headers: { authorization: 'x' } })).toBe(true);
    expect(w.signIns.view({ ...def, headers: { Authorization: 'x' } }, true)).toEqual({ state: 'conflict' });
    expect(w.signIns.view({ ...def, headers: { Authorization: 'x' } }, false)).toBeUndefined();
    expect(w.signIns.view({ transport: 'stdio', command: 'x', args: [], env: {} }, true)).toBeUndefined();
    expect(w.signIns.view(def, false)).toBeUndefined();
    await expect(world({ s256: false }).start()).rejects.toThrow('does not support PKCE with S256');
    await expect(world({ registration: false }).start()).rejects.toThrow('Register one with the provider');
    await expect(w.signIns.start('nowhere', { ...def, url: 'https://nowhere.example/mcp' }, REDIRECT)).rejects.toThrow(SignInRefused);
    expect(serverAddress('https://a.example/mcp#x')).toBe('https://a.example/mcp');
  });

  it('signs in where the server publishes no resource metadata, keeps a token with no lifetime, and refuses a registration or a network that fails', async () => {
    const w = world({ prm: false, bare: true, sendsIss: false });
    const url = await w.start();
    // the SDK's fallback: the authorization server at the server's own origin; the resource is the server's address; no scope asked
    expect(url.origin).toBe(new URL(SERVER).origin);
    expect(url.searchParams.get('resource')).toBe(SERVER);
    expect(url.searchParams.has('scope')).toBe(false);
    await w.signIns.finish({ state: 'state-1', code: 'good-code' });
    expect(w.store.tokens.get(SERVER)).toEqual({ url: SERVER, issuer: new URL(SERVER).origin, redirectUri: REDIRECT, access: 'access-1' });
    expect(w.signIns.view(def, false)).toEqual({ state: 'signed-in', issuer: 'mcp.tracker.example' });
    expect(await w.signIns.token(SERVER)).toBe('access-1');
    // a local server is given as it is
    const local: McpServer = { name: 'local', command: 'x', args: [], env: [] };
    expect(await w.signIns.withToken(local)).toBe(local);
    await expect(world({ registerFails: true }).start()).rejects.toThrow('refused to register FlowBench');
    const down = new SignIns({ store: memoryStore(), now: () => 0, event: () => undefined, fetchFn: () => Promise.reject(new Error('offline')) });
    await expect(down.start('tracker', def, REDIRECT)).rejects.toThrow('does not say how to sign in to it (offline)');
  });

  it('makes a random state of its own, keeps at most so many sign-ins waiting, and forgets ones that waited too long', async () => {
    const store = memoryStore();
    const p = provider();
    let now = 0;
    const own = new SignIns({ store, now: () => now, event: () => undefined, fetchFn: p.fetchFn });
    const first = new URL(await own.start('tracker', def, REDIRECT)).searchParams.get('state') ?? '';
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    for (let i = 0; i < PENDING_MAX; i++) await own.start('tracker', def, REDIRECT);
    // the oldest was dropped for the newest
    await expect(own.finish({ state: first, code: 'good-code', iss: AS })).rejects.toThrow('did not start this sign-in');
    now += SIGN_IN_PENDING_MS + 1;
    const late = new URL(await own.start('tracker', def, REDIRECT)).searchParams.get('state') ?? '';
    expect(late).not.toBe(first);
  });

  it('lapses a token whose authorization server changed, and registers again when the kept client cannot be read', async () => {
    const w = world();
    await w.start();
    await w.signIns.finish({ state: 'state-1', code: 'good-code', iss: AS });
    w.p.issuer = 'https://another.example';
    w.tick(3600_000);
    expect(await w.signIns.token(SERVER)).toBeUndefined();
    expect(w.events.at(-1)).toEqual({ kind: 'lapsed', url: SERVER, why: 'its authorization server is no longer the one that issued the token' });
    const v = world();
    v.store.putClient(AS, REDIRECT, 'not json');
    await v.start();
    v.store.putClient(AS, REDIRECT, '{}');
    await v.start();
    expect(v.p.registered).toBe(2);
  });

  it('never reports a token, a refresh token or a code (condition 3)', async () => {
    const w = world();
    await w.start();
    await w.signIns.finish({ state: 'state-1', code: 'good-code', iss: AS });
    w.tick(3600_000);
    await w.signIns.token(SERVER);
    w.p.refreshFails = true;
    w.tick(3600_000);
    await w.signIns.token(SERVER);
    const said = JSON.stringify(w.events);
    for (const secret of ['access-1', 'access-2', 'refresh-1', 'good-code']) expect(said).not.toContain(secret);
    expect(said).toContain(SERVER);
  });
});
