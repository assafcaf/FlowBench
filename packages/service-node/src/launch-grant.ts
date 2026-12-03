/**
 * Launch grants (ADR-0033): how the Gateway vouches for one Run dialog request it passes on to the
 * server that prepares repositories (the launcher, today the studio inside the web app's server).
 *
 * A grant names the person the Gateway proved, the request's method and path, and when it ends
 * (LG1). It is signed with HMAC-SHA256 under a key only the Gateway and the launcher read (a
 * service secret, ADR-0023), so it can be checked with no call back and no state (LG2). It serves
 * exactly one request: a different method or path, an end in the past, another key or a changed
 * claim is refused (LG3). It lives `LAUNCH_GRANT_MS` at most, so a copy of one is soon useless.
 *
 * Form: `lg1.<claims, base64url JSON>.<signature, base64url>`.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

/** LG1: a grant lives one minute: long enough for one request on a slow machine, short enough to be useless when copied. */
export const LAUNCH_GRANT_MS = 60_000;

const PREFIX = 'lg1';
/** A grant longer than this is refused unread. */
const MAX_GRANT = 4096;

export interface LaunchClaims {
  /** The person the Gateway proved. */
  person: string;
  /** The request's method, upper case. */
  method: string;
  /** The request's path under the launcher, with its query (`/runs/folders?project=p`). */
  path: string;
  /** When the grant ends, in ms since the epoch. */
  until: number;
}

const sign = (key: string, body: string): Buffer => createHmac('sha256', key).update(`${PREFIX}.${body}`).digest();

/** LG1: a grant for one request, ending `LAUNCH_GRANT_MS` after `now`. */
export function mintLaunchGrant(key: string, c: { person: string; method: string; path: string }, now: number): string {
  const claims: LaunchClaims = { person: c.person, method: c.method.toUpperCase(), path: c.path, until: now + LAUNCH_GRANT_MS };
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${PREFIX}.${body}.${sign(key, body).toString('base64url')}`;
}

/** Why a grant is refused, in plain words; never the grant itself. */
export type LaunchGrantCheck = { ok: true; person: string } | { ok: false; why: string };

/** LG2, LG3: the person a grant names, when it is signed with `key` and made for exactly this request now. */
export function checkLaunchGrant(key: string, grant: string, request: { method: string; path: string }, now: number): LaunchGrantCheck {
  if (grant.length > MAX_GRANT) return { ok: false, why: 'The grant is too long.' };
  const parts = grant.split('.');
  if (parts.length !== 3 || parts[0] !== PREFIX) return { ok: false, why: 'This is not a launch grant.' };
  const [, body, sig] = parts as [string, string, string];
  const want = sign(key, body);
  const got = Buffer.from(sig, 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return { ok: false, why: 'The grant is not signed with this server\'s launch key.' };
  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, why: 'The grant\'s claims are not JSON.' };
  }
  if (!isClaims(claims)) return { ok: false, why: 'The grant\'s claims are incomplete.' };
  if (claims.until <= now || claims.until > now + LAUNCH_GRANT_MS * 2) return { ok: false, why: 'The grant has ended. Try again.' };
  if (claims.method !== request.method.toUpperCase() || claims.path !== request.path) return { ok: false, why: 'The grant was made for another request.' };
  return { ok: true, person: claims.person };
}

function isClaims(v: unknown): v is LaunchClaims {
  if (typeof v !== 'object' || v === null) return false;
  const c = v as Record<string, unknown>;
  return typeof c['person'] === 'string' && c['person'] !== '' && typeof c['method'] === 'string' && typeof c['path'] === 'string' && typeof c['until'] === 'number' && Number.isFinite(c['until']);
}
