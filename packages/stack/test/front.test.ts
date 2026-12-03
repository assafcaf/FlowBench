import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { openFront } from '../src/front.js';

const TMP = mkdtempSync(join(tmpdir(), 'fb-front-'));
afterAll(() => {
  rmSync(TMP, { recursive: true, force: true });
});
const definitions = { compiler: 'none', compile: () => Promise.reject(new Error('not used')) };
const quiet = { report: () => undefined, now: () => '2026-12-03T00:00:00.000Z' };

describe('the Gateway process modules (openFront)', () => {
  it('opens the Registry and the Library each in its own folder, and closes both', () => {
    const f = openFront({ FLOWBENCH_REGISTRY_DATA_DIR: join(TMP, 'registry'), FLOWBENCH_LIBRARY_DATA_DIR: join(TMP, 'library') }, { definitions, ...quiet });
    expect(f.registry.database).toBe(join(TMP, 'registry', 'registry.sqlite'));
    expect(f.library.database).toBe(join(TMP, 'library', 'library.sqlite'));
    f.close();
  });

  it('opens the Compiler on the kit when no definitions are given', () => {
    const f = openFront({ FLOWBENCH_REGISTRY_DATA_DIR: join(TMP, 'r2'), FLOWBENCH_LIBRARY_DATA_DIR: join(TMP, 'l2') }, quiet);
    f.close();
  });

  it('refuses naming the variable, and closes the Registry when the Library cannot start', () => {
    expect(() => openFront({ FLOWBENCH_LIBRARY_DATA_DIR: join(TMP, 'l3') }, { definitions, ...quiet })).toThrow(/FLOWBENCH_REGISTRY_DATA_DIR/);
    expect(() => openFront({ FLOWBENCH_REGISTRY_DATA_DIR: join(TMP, 'r4'), FLOWBENCH_LIBRARY_DATA_DIR: 'relative' }, { definitions, ...quiet })).toThrow(/FLOWBENCH_LIBRARY_DATA_DIR/);
    // the Registry's database was closed: it opens again
    openFront({ FLOWBENCH_REGISTRY_DATA_DIR: join(TMP, 'r4'), FLOWBENCH_LIBRARY_DATA_DIR: join(TMP, 'l4') }, { definitions, ...quiet }).close();
  });
});
