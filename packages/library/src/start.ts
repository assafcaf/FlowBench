/**
 * How the Library starts (rule A5, ADR-0008): it proves the Node it runs on, reads its configuration
 * from the environment under its own prefix and proves it, and opens its own database. It refuses to
 * start when any of these fails, naming what to fix.
 *
 * Nothing here reads `process`: the composition root passes in `process.versions.node`, `process.env`
 * and the ports (Judge, Catalog, Ranker), so this is tested on its own.
 */
import { isAbsolute, join } from 'node:path';
import { checkRuntime, fail, ok, readConfig, type Result } from '@flowbench/contracts';
import { z } from 'zod';
import { Library } from './library.js';
import type { Catalog, Judge, Ranker } from './ports.js';
import { SqliteLibraryStore } from './sqlite.js';

export const LIBRARY_ENV_PREFIX = 'FLOWBENCH_LIBRARY_';

/** The Library's settings. Each is required: nothing runs on a default nobody chose. */
export const LibraryConfig = z.strictObject({
  /** The folder that holds the Library's database, and nothing of any other service's. An absolute path. */
  FLOWBENCH_LIBRARY_DATA_DIR: z.string().min(1).refine(isAbsolute, 'must be an absolute path'),
});

/** The database's file name inside the data folder. */
export const DATABASE_FILE = 'library.sqlite';

export interface OpenedLibrary {
  library: Library;
  store: SqliteLibraryStore;
  /** Where its database is. */
  database: string;
}

export interface StartInput {
  nodeVersion: string;
  env: Readonly<Record<string, string | undefined>>;
  judge: Judge;
  catalog: Catalog;
  ranker: Ranker;
  now: () => string;
  newId: () => string;
  onError: (error: Error) => void;
  version: string;
}

/** Start the Library, or say why it cannot. */
export function openLibrary(i: StartInput): Result<OpenedLibrary> {
  const node = checkRuntime(i.nodeVersion);
  if (!node.ok) return node;
  const config = readConfig(LibraryConfig, i.env, LIBRARY_ENV_PREFIX);
  if (!config.ok) return config;
  const database = join(config.value.FLOWBENCH_LIBRARY_DATA_DIR, DATABASE_FILE);
  let store: SqliteLibraryStore;
  try {
    store = new SqliteLibraryStore(database, { now: i.now });
  } catch (e) {
    return fail('unavailable', `The Library cannot open its database ${database}: ${String(e)}`);
  }
  return ok({ library: new Library({ store, judge: i.judge, catalog: i.catalog, ranker: i.ranker, now: i.now, newId: i.newId, onError: i.onError, version: i.version }), store, database });
}
