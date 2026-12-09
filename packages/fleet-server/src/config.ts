/**
 * Fleet's configuration: read from the environment under `FLOWBENCH_FLEET_`, proven before
 * anything opens. A problem is reported by variable name only, never by value (SE2).
 */
import { hostname } from 'node:os';
import { isAbsolute } from 'node:path';
import { readConfig, type Result } from '@flowbench/contracts';
import { z } from 'zod';

export const ENV_PREFIX = 'FLOWBENCH_FLEET_';

/** FL1: Fleet answers only this machine unless told otherwise; only the Gateway and the engine call it. */
export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 7433;
/** Shutdown has 10 s to stop listening and close the store, as the engine's (P5). */
export const DEFAULT_SHUTDOWN_MS = 10_000;

const absolute = z.string().refine(isAbsolute, { error: 'must be an absolute path' });

const Schema = z.object({
  FLOWBENCH_FLEET_DATA_DIR: absolute,
  FLOWBENCH_FLEET_HOST: z.string().min(1).default(DEFAULT_HOST),
  FLOWBENCH_FLEET_PORT: z.coerce.number().int().min(0).max(65_535).default(DEFAULT_PORT),
  FLOWBENCH_FLEET_GATEWAY_TOKEN_FILE: absolute,
  FLOWBENCH_FLEET_ENGINE_TOKEN_FILE: absolute,
  FLOWBENCH_FLEET_SHUTDOWN_MS: z.coerce.number().int().min(100).max(600_000).default(DEFAULT_SHUTDOWN_MS),
  FLOWBENCH_FLEET_INSTANCE: z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/).optional(),
});

export interface FleetConfig {
  dataDir: string;
  host: string;
  port: number;
  /** The service token the Gateway presents. */
  gatewayTokenFile: string;
  /** The service token the engine presents. */
  engineTokenFile: string;
  shutdownMs: number;
  /** This process's name in its log. */
  instance: string;
}

/** The configuration from `env`; `pid` names the default instance. */
export function fleetConfig(env: Readonly<Record<string, string | undefined>>, pid: number): Result<FleetConfig> {
  const r = readConfig(Schema, env, ENV_PREFIX);
  if (!r.ok) return r;
  const c = r.value;
  return {
    ok: true,
    value: {
      dataDir: c.FLOWBENCH_FLEET_DATA_DIR,
      host: c.FLOWBENCH_FLEET_HOST,
      port: c.FLOWBENCH_FLEET_PORT,
      gatewayTokenFile: c.FLOWBENCH_FLEET_GATEWAY_TOKEN_FILE,
      engineTokenFile: c.FLOWBENCH_FLEET_ENGINE_TOKEN_FILE,
      shutdownMs: c.FLOWBENCH_FLEET_SHUTDOWN_MS,
      instance: c.FLOWBENCH_FLEET_INSTANCE ?? `${hostname()}:${String(pid)}`,
    },
  };
}
