/**
 * ADR-0057: the engine signs in to a remote tool server with OAuth, through the person's browser.
 * The engine is the OAuth client: it keeps the code verifier, the client registration and the
 * tokens, and gives a token only to the server it was issued for (by address), only in the
 * `Authorization` header, and never where the server's definition sets that header itself
 * (ADR-0041/0042: the person's definition wins over plumbing).
 *
 * Every OAuth step is the MCP SDK's (condition 5): discovery (RFC 9728, RFC 8414),
 * Dynamic Client Registration (RFC 7591), the authorization URL with PKCE S256 and `resource`
 * (RFC 8707), the code exchange and the refresh. This module adds only what the SDK leaves to its
 * caller: which client to use, the single-use pending sign-in and its `state`, the `iss` check
 * (RFC 9207), and when a token lapses. It writes no cryptography of its own; `state` comes from
 * `randomBytes`.
 *
 * Nothing here logs, throws or answers a token (condition 3): the events it reports name the
 * server's address and what happened.
 */
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { discoverOAuthServerInfo, exchangeAuthorization, refreshAuthorization, registerClient, startAuthorization } from '@modelcontextprotocol/sdk/client/auth.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { AuthorizationServerMetadata, OAuthClientInformationFull, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { OAuthClientInformationFullSchema } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { McpServer } from '@agentclientprotocol/sdk';
import type { PlanServer, ServerSignIn } from '@flowbench/contracts';

/** How long a started sign-in waits for the browser's return. */
export const SIGN_IN_PENDING_MS = 10 * 60_000;
/** A token this close to its expiry is refreshed before it is given to a server. */
export const REFRESH_BEFORE_MS = 5 * 60_000;
/** At most this many sign-ins wait at once; a new one past it drops the oldest. */
export const PENDING_MAX = 50;

/** A token kept for one server's address. */
export interface KeptToken {
  /** The server's address, as its definition names it: the only one this token is given to. */
  url: string;
  /** The authorization server that issued it (its metadata's `issuer`). */
  issuer: string;
  /** The client it was issued to, by the registration's redirect URI. */
  redirectUri: string;
  access: string;
  refresh?: string;
  /** When the access token expires (ms since the epoch), when the server said. */
  expiresAt?: number;
  /** Set when the token expired or a refresh failed: the server needs a sign-in again. */
  lapsed?: boolean;
}

/** Where sign-ins are kept: the engine's setup store (ADR-0046). */
export interface SignInStore {
  /** The client registered with `issuer` for `redirectUri`, as the registration answered it. */
  client(issuer: string, redirectUri: string): string | undefined;
  putClient(issuer: string, redirectUri: string, client: string): void;
  token(url: string): KeptToken | undefined;
  putToken(t: KeptToken): void;
  forgetToken(url: string): boolean;
}

/** What happened to a sign-in, for the engine's log: never a token. */
export type SignInEvent = { kind: 'started' | 'finished' | 'refreshed' | 'lapsed' | 'refused' | 'forgotten'; url: string; why?: string };

export interface SignInOptions {
  store: SignInStore;
  now: () => number;
  /** Reports what happened (the engine's log line). */
  event: (e: SignInEvent) => void;
  /** How the engine reaches the servers (tests answer them). */
  fetchFn?: FetchLike;
  /** The `state` of a new sign-in (tests fix it); 32 random bytes by default. */
  state?: () => string;
}

/** A started sign-in waiting for the browser's return. */
interface Pending {
  server: string;
  url: string;
  redirectUri: string;
  verifier: string;
  issuer: string;
  authorizationServer: string;
  metadata: AuthorizationServerMetadata;
  client: OAuthClientInformationFull;
  resource: string;
  expiresAt: number;
}

/** A refusal the person can act on, in their words. */
export class SignInRefused extends Error {}

/** The server's address a token is bound to: its URL without a fragment. */
export function serverAddress(url: string): string {
  const u = new URL(url);
  u.hash = '';
  return u.href;
}

/** Whether a definition sets its own `Authorization` header: then no sign-in is offered or used (condition 4). */
export function ownsAuthorization(def: PlanServer): boolean {
  return def.transport !== 'stdio' && Object.keys(def.headers).some((h) => h.toLowerCase() === 'authorization');
}

export class SignIns {
  private readonly pending = new Map<string, Pending>();
  private readonly fetchFn: FetchLike;

  constructor(private readonly o: SignInOptions) {
    this.fetchFn = o.fetchFn ?? ((url, init) => fetch(url, init));
  }

  /**
   * Starts a sign-in to the server `server` at `def.url`, returning to `redirectUri`: discovers its
   * authorization server, finds or registers a client, and answers the address the person opens.
   */
  async start(server: string, def: PlanServer, redirectUri: string): Promise<string> {
    if (def.transport === 'stdio') throw new SignInRefused(`"${server}" is a local server: it reads its credentials from its environment, never from a sign-in.`);
    if (ownsAuthorization(def)) throw new SignInRefused(`"${server}"'s definition sets its own Authorization header, which FlowBench never replaces. Remove it from the plugin to sign in here instead.`);
    const url = serverAddress(def.url);
    const fetchFn = this.fetchFn;
    const info = await discoverOAuthServerInfo(url, { fetchFn }).catch((e: unknown) => {
      throw new SignInRefused(`"${server}" does not say how to sign in to it (${message(e)}).`);
    });
    const metadata = info.authorizationServerMetadata;
    if (metadata === undefined) throw new SignInRefused(`"${server}"'s authorization server ${info.authorizationServerUrl} publishes no metadata, so FlowBench cannot check that it is safe to sign in there.`);
    if (!(metadata.code_challenge_methods_supported ?? []).includes('S256')) throw new SignInRefused(`"${server}"'s authorization server does not support PKCE with S256, which FlowBench requires.`);
    const client = await this.clientFor(server, info.authorizationServerUrl, metadata, redirectUri);
    const resource = info.resourceMetadata?.resource ?? url;
    const scopes = info.resourceMetadata?.scopes_supported ?? [];
    const state = this.o.state?.() ?? randomBytes(32).toString('base64url');
    const started = await startAuthorization(info.authorizationServerUrl, { metadata, clientInformation: client, redirectUrl: redirectUri, state, resource, ...(scopes.length > 0 ? { scope: scopes.join(' ') } : {}) });
    this.sweep();
    if (this.pending.size >= PENDING_MAX) {
      const oldest = this.pending.keys().next();
      if (oldest.done !== true) this.pending.delete(oldest.value);
    }
    this.pending.set(state, { server, url, redirectUri, verifier: started.codeVerifier, issuer: metadata.issuer, authorizationServer: info.authorizationServerUrl, metadata, client, resource, expiresAt: this.o.now() + SIGN_IN_PENDING_MS });
    this.o.event({ kind: 'started', url });
    return started.authorizationUrl.href;
  }

  /**
   * Finishes a sign-in from the browser's return (condition 2): a `state` this engine did not
   * make, one that expired or one already used is refused; so is an `iss` that is not the issuer
   * the sign-in started with (RFC 9207), or none where the issuer says it sends one. Only then is
   * the code exchanged, and the token kept for the server's address.
   */
  async finish(r: { state: string; code?: string | undefined; iss?: string | undefined; error?: string | undefined }): Promise<{ server: string; url: string }> {
    const p = this.pending.get(r.state);
    // single-use: taken out before anything else, so a second return with the same state is refused
    this.pending.delete(r.state);
    if (p === undefined) throw this.refused('', 'FlowBench did not start this sign-in, or it was already used. Start it again from Settings › Runs.');
    if (this.o.now() > p.expiresAt) throw this.refused(p.url, 'This sign-in waited too long. Start it again from Settings › Runs.');
    if (r.iss !== undefined ? r.iss !== p.issuer : sendsIss(p.metadata)) throw this.refused(p.url, 'The sign-in came back from another server than the one it went to, so FlowBench did not use it. Start it again from Settings › Runs.');
    if (r.error !== undefined) throw this.refused(p.url, `The sign-in was not completed (${r.error}). Start it again from Settings › Runs.`);
    if (r.code === undefined) throw this.refused(p.url, 'The sign-in came back without a code. Start it again from Settings › Runs.');
    const fetchFn = this.fetchFn;
    let tokens: OAuthTokens;
    try {
      tokens = await exchangeAuthorization(p.authorizationServer, { metadata: p.metadata, clientInformation: p.client, authorizationCode: r.code, codeVerifier: p.verifier, redirectUri: p.redirectUri, resource: p.resource, fetchFn });
    } catch (e) {
      throw this.refused(p.url, `"${p.server}"'s authorization server refused the sign-in (${message(e)}). Start it again from Settings › Runs.`);
    }
    this.o.store.putToken(this.kept(p.url, p.issuer, p.redirectUri, tokens));
    this.o.event({ kind: 'finished', url: p.url });
    return { server: p.server, url: p.url };
  }

  /** Forgets the token kept for a server's address; whether there was one. */
  forget(url: string): boolean {
    const gone = this.o.store.forgetToken(serverAddress(url));
    if (gone) this.o.event({ kind: 'forgotten', url: serverAddress(url) });
    return gone;
  }

  /** Where a server's sign-in stands, as Settings shows it: never a token. */
  view(def: PlanServer, needsSignIn: boolean): ServerSignIn | undefined {
    if (def.transport === 'stdio') return undefined;
    if (ownsAuthorization(def)) return needsSignIn ? { state: 'conflict' } : undefined;
    const t = this.o.store.token(serverAddress(def.url));
    if (t === undefined) return needsSignIn ? { state: 'offered' } : undefined;
    const issuer = hostOf(t.issuer);
    if (t.lapsed === true) return { state: 'lapsed', issuer };
    return { state: 'signed-in', issuer, ...(t.expiresAt !== undefined ? { until: new Date(t.expiresAt).toISOString() } : {}) };
  }

  /**
   * The access token for a server's address, refreshed first when it is within
   * `REFRESH_BEFORE_MS` of its expiry (condition 3's refresh, ADR-0057 decision 4). A token that
   * expired with no refresh token, or whose refresh fails, lapses: none is given, and the server's
   * check answers that it needs a sign-in, so a step stops before its turn.
   */
  async token(url: string): Promise<string | undefined> {
    const at = serverAddress(url);
    const t = this.o.store.token(at);
    if (t === undefined || t.lapsed === true) return undefined;
    if (t.expiresAt === undefined || t.expiresAt - this.o.now() > REFRESH_BEFORE_MS) return t.access;
    if (t.refresh === undefined) {
      if (t.expiresAt > this.o.now()) return t.access;
      this.lapse(t, 'its token expired and the server gave no refresh token');
      return undefined;
    }
    const client = this.client(t.issuer, t.redirectUri);
    if (client === undefined) {
      this.lapse(t, 'the client it was issued to is no longer kept');
      return undefined;
    }
    const fetchFn = this.fetchFn;
    try {
      const info = await discoverOAuthServerInfo(at, { fetchFn });
      if (info.authorizationServerMetadata?.issuer !== t.issuer) {
        this.lapse(t, 'its authorization server is no longer the one that issued the token');
        return undefined;
      }
      const tokens = await refreshAuthorization(info.authorizationServerUrl, { metadata: info.authorizationServerMetadata, clientInformation: client, refreshToken: t.refresh, resource: info.resourceMetadata?.resource ?? at, fetchFn });
      // a server that issues no new refresh token keeps the old one valid (RFC 6749 §6)
      const next = this.kept(at, t.issuer, t.redirectUri, { ...tokens, ...(tokens.refresh_token === undefined ? { refresh_token: t.refresh } : {}) });
      this.o.store.putToken(next);
      this.o.event({ kind: 'refreshed', url: at });
      return next.access;
    } catch (e) {
      this.lapse(t, `refreshing its token failed (${message(e)})`);
      return undefined;
    }
  }

  /**
   * A server as a step is given it, with the engine's token for its address in the
   * `Authorization` header: only an HTTP server, only one whose definition sets no
   * `Authorization` header of its own, and only for the address the token was issued for.
   */
  async withToken(spec: McpServer): Promise<McpServer> {
    if (!('type' in spec) || spec.type !== 'http') return spec;
    if (spec.headers.some((h) => h.name.toLowerCase() === 'authorization')) return spec;
    const token = await this.token(spec.url);
    return token === undefined ? spec : { ...spec, headers: [...spec.headers, { name: 'Authorization', value: `Bearer ${token}` }] };
  }

  /** The client registered with an issuer for a redirect URI, else one registered now (Dynamic Client Registration). */
  private async clientFor(server: string, authorizationServer: string, metadata: AuthorizationServerMetadata, redirectUri: string): Promise<OAuthClientInformationFull> {
    const kept = this.client(metadata.issuer, redirectUri);
    if (kept !== undefined) return kept;
    if (metadata.registration_endpoint === undefined) throw new SignInRefused(`"${server}"'s authorization server lets no client register itself, and FlowBench has no client of its own there. Register one with the provider for ${redirectUri} (ADR-0057 decision 2).`);
    const fetchFn = this.fetchFn;
    let client: OAuthClientInformationFull;
    try {
      client = await registerClient(authorizationServer, {
        metadata,
        clientMetadata: { client_name: 'FlowBench', redirect_uris: [redirectUri], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' },
        fetchFn,
      });
    } catch (e) {
      throw new SignInRefused(`"${server}"'s authorization server refused to register FlowBench (${message(e)}).`);
    }
    // registered once and kept per issuer and redirect URI: registering again orphans earlier grants
    this.o.store.putClient(metadata.issuer, redirectUri, JSON.stringify(client));
    return client;
  }

  private client(issuer: string, redirectUri: string): OAuthClientInformationFull | undefined {
    const raw = this.o.store.client(issuer, redirectUri);
    if (raw === undefined) return undefined;
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return undefined;
    }
    const c = OAuthClientInformationFullSchema.safeParse(json);
    return c.success ? c.data : undefined;
  }

  private kept(url: string, issuer: string, redirectUri: string, tokens: OAuthTokens): KeptToken {
    return {
      url,
      issuer,
      redirectUri,
      access: tokens.access_token,
      ...(tokens.refresh_token !== undefined ? { refresh: tokens.refresh_token } : {}),
      ...(tokens.expires_in !== undefined ? { expiresAt: this.o.now() + tokens.expires_in * 1000 } : {}),
    };
  }

  private lapse(t: KeptToken, why: string): void {
    this.o.store.putToken({ ...t, lapsed: true });
    this.o.event({ kind: 'lapsed', url: t.url, why });
  }

  private refused(url: string, why: string): SignInRefused {
    this.o.event({ kind: 'refused', url, why });
    return new SignInRefused(why);
  }

  private sweep(): void {
    const now = this.o.now();
    for (const [k, p] of this.pending) if (now > p.expiresAt) this.pending.delete(k);
  }
}

/** Whether an authorization server says it sends `iss` with its answer (RFC 9207), read from its metadata as published. */
const IssSupport = z.looseObject({ authorization_response_iss_parameter_supported: z.boolean().optional() });
function sendsIss(metadata: AuthorizationServerMetadata): boolean {
  const m = IssSupport.safeParse(metadata);
  return m.success && m.data.authorization_response_iss_parameter_supported === true;
}

/** The issuer as Settings names it: its host, else as it is written. */
function hostOf(issuer: string): string {
  try {
    return new URL(issuer).host;
  } catch {
    return issuer;
  }
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
