/** How the Library starts (rule A5): the runtime, its configuration, its database. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LIBRARY_CONTRACT, NODE_MINIMUM } from '@flowbench/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { DATABASE_FILE, openLibrary, type StartInput } from '../src/index.js';
import { catalogOf, clock, ids, testJudge, testRanker } from './support.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function dir(): string {
  const d = mkdtempSync(join(tmpdir(), 'fb-library-start-'));
  dirs.push(d);
  return d;
}

const input = (env: Record<string, string | undefined>, nodeVersion = NODE_MINIMUM): StartInput => ({
  nodeVersion,
  env,
  judge: testJudge(),
  catalog: catalogOf([]),
  ranker: testRanker(),
  now: clock(),
  newId: ids(),
  onError: () => undefined,
  version: '0.1.0',
});

describe('openLibrary', () => {
  it('opens its own database in its data folder and is ready (LIB54)', async () => {
    const d = dir();
    const r = openLibrary(input({ FLOWBENCH_LIBRARY_DATA_DIR: d, PATH: '/usr/bin', FLOWBENCH_REGISTRY_DATA_DIR: '/elsewhere' }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.database).toBe(join(d, DATABASE_FILE));
    expect(await r.value.library.ready()).toEqual({ ok: true, value: { service: 'library', version: '0.1.0', ready: true, checks: [{ name: 'database', ok: true }], contracts: [LIBRARY_CONTRACT] } });
    r.value.store.close();
  });

  it('refuses an older Node, naming both versions (LIB55)', () => {
    const r = openLibrary(input({ FLOWBENCH_LIBRARY_DATA_DIR: dir() }, '22.23.5'));
    expect(r.ok ? '' : r.error.code).toBe('incompatible');
  });

  it('refuses a missing, relative or misspelt setting, never echoing a value (LIB56)', () => {
    const cases: Array<[Record<string, string>, string]> = [
      [{}, 'FLOWBENCH_LIBRARY_DATA_DIR'],
      [{ FLOWBENCH_LIBRARY_DATA_DIR: 'relative/secret-path' }, 'must be an absolute path'],
      [{ FLOWBENCH_LIBRARY_DATA_DIR: dir(), FLOWBENCH_LIBRARY_DATADIR: 'secret-value' }, 'FLOWBENCH_LIBRARY_DATADIR'],
    ];
    for (const [env, words] of cases) {
      const r = openLibrary(input(env));
      expect(r.ok ? '' : r.error.code).toBe('invalid');
      if (!r.ok) {
        expect(r.error.message).toContain(words);
        expect(r.error.message).not.toContain('secret');
      }
    }
  });

  it('says why when its database cannot open (LIB57)', () => {
    const d = dir();
    writeFileSync(join(d, 'not-a-folder'), 'x');
    const r = openLibrary(input({ FLOWBENCH_LIBRARY_DATA_DIR: join(d, 'not-a-folder') }));
    expect(r.ok ? '' : r.error.code).toBe('unavailable');
    if (!r.ok) expect(r.error.message).toContain('The Library cannot open its database');
  });
});
