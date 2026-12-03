/**
 * The Gateway's configuration (docs/engine-service-spec.md GW1): read from the environment under
 * `FLOWBENCH_GATEWAY_`, proven before anything opens. A problem is reported by variable name only,
 * never by value (SE2).
 */
import { isAbsolute } from 'node:path';
import { fail, readConfig, type Result } from '@flowbench/contracts';
import { z } from 'zod';

export const ENV_PREFIX = 'FLOWBENCH_GATEWAY_';

/** GA1: the Gateway answers only this machine unless told otherwise. */
export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 7430;
/** GA2: a session lasts 12 hours: a working day, then sign in again. */
export const DEFAULT_SESSION_MS = 12 * 60 * 60 * 1000;
/** GA8: shutdown has 10 s to end streams and close the store. */
export const DEFAULT_SHUTDOWN_MS = 10_000;

const absolute = z.string().refine(isAbsolute, { error: 'must be an absolute path' });
const ms = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

const Schema = z.object({
  FLOWBENCH_GATEWAY_DATA_DIR: absolute,
  FLOWBENCH_GATEWAY_HOST: z.string().min(1).default(DEFAULT_HOST),
  FLOWBENCH_GATEWAY_PORT: z.coerce.number().int().min(0).max(65_535).default(DEFAULT_PORT),
  /** The engine's base URL (`http://127.0.0.1:7431`): http or https, no path, query or credentials. */
  FLOWBENCH_GATEWAY_ENGINE_URL: z.url({ protocol: /^https?$/ }).refine((u) => {
    const url = new URL(u);
    return url.pathname === '/' && url.search === '' && url.username === '' && url.password === '';
  }, { error: 'must be an http(s) URL with no path, query or credentials' }),
  /** The file that holds the engine's service token (ADR-0024). */
  FLOWBENCH_GATEWAY_ENGINE_TOKEN_FILE: absolute,
  /** The Assistant's base URL (docs/assistant-spec.md §6); absent: this Gateway has no Assistant. */
  FLOWBENCH_GATEWAY_ASSISTANT_URL: z.url({ protocol: /^https?$/ }).refine((u) => {
    const url = new URL(u);
    return url.pathname === '/' && url.search === '' && url.username === '' && url.password === '';
  }, { error: 'must be an http(s) URL with no path, query or credentials' }).optional(),
  /** The file that holds the Assistant's service token; given exactly when the URL is. */
  FLOWBENCH_GATEWAY_ASSISTANT_TOKEN_FILE: absolute.optional(),
  /** GW14: the launcher's base URL (the web app's `/__flowbench/claude`): http or https, a path, no query or credentials; absent: no Run dialog through this Gateway. */
  FLOWBENCH_GATEWAY_LAUNCHER_URL: z.url({ protocol: /^https?$/ }).refine((u) => {
    const url = new URL(u);
    return url.search === '' && url.hash === '' && url.username === '' && url.password === '';
  }, { error: 'must be an http(s) URL with no query or credentials' }).optional(),
  /** The file that holds the key launch grants are signed with (ADR-0033); given exactly when the URL is. */
  FLOWBENCH_GATEWAY_LAUNCHER_KEY_FILE: absolute.optional(),
  FLOWBENCH_GATEWAY_SESSION_MS: ms(60_000, 30 * 24 * 60 * 60 * 1000).default(DEFAULT_SESSION_MS),
  FLOWBENCH_GATEWAY_SHUTDOWN_MS: ms(100, 600_000).default(DEFAULT_SHUTDOWN_MS),
});

export interface GatewayConfig {
  dataDir: string;
  host: string;
  port: number;
  /** The engine's base URL, without a trailing slash. */
  engineUrl: string;
  engineTokenFile: string;
  /** The Assistant, when this Gateway has one. */
  assistant?: { url: string; tokenFile: string };
  /** The launcher (ADR-0033), when this Gateway passes the Run dialog on. */
  launcher?: { url: string; keyFile: string };
  sessionMs: number;
  shutdownMs: number;
}

export function gatewayConfig(env: Readonly<Record<string, string | undefined>>): Result<GatewayConfig> {
  const r = readConfig(Schema, env, ENV_PREFIX);
  if (!r.ok) return r;
  const c = r.value;
  const aUrl = c.FLOWBENCH_GATEWAY_ASSISTANT_URL;
  const aToken = c.FLOWBENCH_GATEWAY_ASSISTANT_TOKEN_FILE;
  if ((aUrl === undefined) !== (aToken === undefined)) {
    const missing = aUrl === undefined ? 'FLOWBENCH_GATEWAY_ASSISTANT_URL' : 'FLOWBENCH_GATEWAY_ASSISTANT_TOKEN_FILE';
    return fail('invalid', `The configuration is not valid: ${missing}: is required when the other Assistant setting is given.`, { problems: [{ name: missing, problem: 'is required when the other Assistant setting is given' }] });
  }
  const lUrl = c.FLOWBENCH_GATEWAY_LAUNCHER_URL;
  const lKey = c.FLOWBENCH_GATEWAY_LAUNCHER_KEY_FILE;
  if ((lUrl === undefined) !== (lKey === undefined)) {
    const missing = lUrl === undefined ? 'FLOWBENCH_GATEWAY_LAUNCHER_URL' : 'FLOWBENCH_GATEWAY_LAUNCHER_KEY_FILE';
    return fail('invalid', `The configuration is not valid: ${missing}: is required when the other launcher setting is given.`, { problems: [{ name: missing, problem: 'is required when the other launcher setting is given' }] });
  }
  return {
    ok: true,
    value: {
      dataDir: c.FLOWBENCH_GATEWAY_DATA_DIR,
      host: c.FLOWBENCH_GATEWAY_HOST,
      port: c.FLOWBENCH_GATEWAY_PORT,
      engineUrl: new URL(c.FLOWBENCH_GATEWAY_ENGINE_URL).origin,
      engineTokenFile: c.FLOWBENCH_GATEWAY_ENGINE_TOKEN_FILE,
      ...(aUrl !== undefined && aToken !== undefined ? { assistant: { url: new URL(aUrl).origin, tokenFile: aToken } } : {}),
      ...(lUrl !== undefined && lKey !== undefined ? { launcher: { url: lUrl.replace(/\/+$/, ''), keyFile: lKey } } : {}),
      sessionMs: c.FLOWBENCH_GATEWAY_SESSION_MS,
      shutdownMs: c.FLOWBENCH_GATEWAY_SHUTDOWN_MS,
    },
  };
}
