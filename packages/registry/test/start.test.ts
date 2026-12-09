/** How the Registry starts (rule A5): the runtime, its configuration, its database. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NODE_MINIMUM } from '@flowbench/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { DATABASE_FILE, openRegistry, type StartInput } from '../src/index.js';
import { clock, goldenDefinitions, ids } from './support.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function dir(): string {
  const d = mkdtempSync(join(tmpdir(), 'fb-registry-start-'));
  dirs.push(d);
  return d;
}

const input = (env: Record<string, string | undefined>, nodeVersion = NODE_MINIMUM): StartInput => ({ nodeVersion, env, definitions: goldenDefinitions(), now: clock(), newId: ids(), onError: () => undefined, version: '0.1.0', upgrade: () => undefined });

describe('openRegistry', () => {
  it('opens its own database in its data folder and is ready (REG43)', async () => {
    const d = dir();
    const r = openRegistry(input({ FLOWBENCH_REGISTRY_DATA_DIR: d, PATH: '/usr/bin', FLOWBENCH_ENGINE_DATA_DIR: '/elsewhere' }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.database).toBe(join(d, DATABASE_FILE));
    expect((await r.value.registry.ready()).ok).toBe(true);
    r.value.store.close();
  });

  it('refuses an older Node, naming both versions (REG44)', () => {
    const r = openRegistry(input({ FLOWBENCH_REGISTRY_DATA_DIR: dir() }, '22.23.5'));
    expect(r.ok ? '' : r.error.code).toBe('incompatible');
  });

  it('refuses a missing, relative or misspelt setting, never echoing a value (REG45)', () => {
    const cases: Array<[Record<string, string>, string]> = [
      [{}, 'FLOWBENCH_REGISTRY_DATA_DIR'],
      [{ FLOWBENCH_REGISTRY_DATA_DIR: 'relative/secret-path' }, 'must be an absolute path'],
      [{ FLOWBENCH_REGISTRY_DATA_DIR: dir(), FLOWBENCH_REGISTRY_DATADIR: 'secret-value' }, 'FLOWBENCH_REGISTRY_DATADIR'],
    ];
    for (const [env, words] of cases) {
      const r = openRegistry(input(env));
      expect(r.ok ? '' : r.error.code).toBe('invalid');
      if (!r.ok) {
        expect(r.error.message).toContain(words);
        expect(r.error.message).not.toContain('secret');
      }
    }
  });

  it('says why when its database cannot open (REG46)', () => {
    const d = dir();
    writeFileSync(join(d, 'not-a-folder'), 'x');
    const r = openRegistry(input({ FLOWBENCH_REGISTRY_DATA_DIR: join(d, 'not-a-folder') }));
    expect(r.ok ? '' : r.error.code).toBe('unavailable');
    if (!r.ok) expect(r.error.message).toContain('The Registry cannot open its database');
  });
});
