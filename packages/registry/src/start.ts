/**
 * How the Registry starts (rule A5, ADR-0008): it proves the Node it runs on, reads its
 * configuration from the environment under its own prefix and proves it, and opens its own
 * database. It refuses to start when any of these fails, naming what to fix.
 *
 * Nothing here reads `process`: the composition root passes in `process.versions.node`,
 * `process.env` and the compiler (the Definitions port), so this is tested on its own.
 */
import { isAbsolute, join } from 'node:path';
import { checkRuntime, fail, ok, readConfig, type Result } from '@flowbench/contracts';
import { z } from 'zod';
import type { Definitions } from './definitions.js';
import { Registry, type Upgrade } from './registry.js';
import { SqliteRegistryStore } from './sqlite.js';

export const REGISTRY_ENV_PREFIX = 'FLOWBENCH_REGISTRY_';

/** The Registry's settings. Each is required: nothing runs on a default nobody chose. */
export const RegistryConfig = z.strictObject({
  /** The folder that holds the Registry's database, and nothing of any other service's. An absolute path. */
  FLOWBENCH_REGISTRY_DATA_DIR: z.string().min(1).refine(isAbsolute, 'must be an absolute path'),
});

/** The database's file name inside the data folder. */
export const DATABASE_FILE = 'registry.sqlite';

export interface OpenedRegistry {
  registry: Registry;
  store: SqliteRegistryStore;
  /** Where its database is. */
  database: string;
}

export interface StartInput {
  nodeVersion: string;
  env: Readonly<Record<string, string | undefined>>;
  definitions: Definitions;
  now: () => string;
  newId: () => string;
  onError: (error: Error) => void;
  version: string;
  /** The format upgrade (`RegistryOptions.upgrade`). */
  upgrade: Upgrade;
}

/** Start the Registry, or say why it cannot. */
export function openRegistry(i: StartInput): Result<OpenedRegistry> {
  const node = checkRuntime(i.nodeVersion);
  if (!node.ok) return node;
  const config = readConfig(RegistryConfig, i.env, REGISTRY_ENV_PREFIX);
  if (!config.ok) return config;
  const database = join(config.value.FLOWBENCH_REGISTRY_DATA_DIR, DATABASE_FILE);
  let store: SqliteRegistryStore;
  try {
    store = new SqliteRegistryStore(database, { now: i.now });
  } catch (e) {
    return fail('unavailable', `The Registry cannot open its database ${database}: ${String(e)}`);
  }
  return ok({ registry: new Registry({ store, definitions: i.definitions, now: i.now, newId: i.newId, onError: i.onError, version: i.version, upgrade: i.upgrade }), store, database });
}
