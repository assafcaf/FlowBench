/**
 * QA P14-1, ADR-0055 item 4: in dev mode a change to any file a service is built from restarts that
 * service. What it watches is its import graph as the images bundle it (docker/graph.mjs), and it
 * watches folders, so a file replaced by `docker compose watch` (remove, then create) is seen every time.
 */
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
// @ts-expect-error: plain JavaScript tooling beside docker/build.mjs, with no types of its own
import { devRun as devRunJs } from '../../../docker/dev-run.mjs';
// @ts-expect-error: as above
import { ENTRIES as ENTRIES_JS, ROOT as ROOT_JS, sourcesOf as sourcesOfJs } from '../../../docker/graph.mjs';

interface Run { files: () => Set<string>; close: () => Promise<void> }
const devRun = devRunJs as (entry: string, args?: string[], o?: { root?: string; settleMs?: number; graceMs?: number }) => Promise<Run>;
const sourcesOf = sourcesOfJs as (entry: string, root?: string) => Promise<string[]>;
const ENTRIES = ENTRIES_JS as Record<string, string>;
const ROOT = ROOT_JS as string;

const TMP = mkdtempSync(join(tmpdir(), 'fb-devrun-'));
afterAll(() => {
  rmSync(TMP, { recursive: true, force: true });
});

describe('dev mode restarts a service when a file it is built from changes (QA P14-1)', () => {
  it('DEV1: a contracts change reaches every service that imports the contracts, from the same graph the images bundle', async () => {
    const contracts = join(ROOT, 'packages', 'contracts', 'src', 'engine.ts');
    for (const service of ['engine', 'assistant', 'gateway', 'web', 'draft']) {
      const entry = ENTRIES[service];
      if (entry === undefined) throw new Error(`no entry for ${service}`);
      const files = await sourcesOf(entry);
      expect(files, service).toContain(contracts);
      expect(files, service).toContain(join(ROOT, entry));
      expect(files.some((f) => f.includes('node_modules')), service).toBe(false);
    }
    // the Gateway is built from the engine's contract and the Gateway's own sources, not the web app's
    const gateway = await sourcesOf(ENTRIES['gateway'] ?? '');
    expect(gateway).toContain(join(ROOT, 'packages', 'gateway', 'src', 'gateway.ts'));
    expect(gateway.some((f) => f.startsWith(join(ROOT, 'apps')))).toBe(false);
  }, 60_000);

  it('DEV2: a file replaced (remove, then create, as compose watch syncs) restarts the service every time, and a new import is watched', async () => {
    const dir = join(TMP, 'svc');
    const log = join(TMP, 'starts.log');
    rmSync(dir, { recursive: true, force: true });
    writeFileSync(log, '');
    mkdirSync(dir);
    const replace = (name: string, text: string): void => {
      rmSync(join(dir, name), { force: true });
      writeFileSync(join(dir, name), text);
    };
    replace('dep.ts', 'export const value = 1;\n');
    replace('main.ts', [`import { appendFileSync } from 'node:fs';`, `import { value } from './dep.ts';`, `appendFileSync(${JSON.stringify(log)}, \`started \${String(value)}\\n\`);`, 'setInterval(() => undefined, 60_000);', ''].join('\n'));
    const starts = (): string[] => readFileSync(log, 'utf8').split('\n').filter((l) => l !== '');
    const run = await devRun(join(dir, 'main.ts'), [], { root: ROOT, settleMs: 50 });
    try {
      await vi.waitFor(() => { expect(starts()).toEqual(['started 1']); }, { timeout: 15_000, interval: 50 });
      expect(run.files().has(join(dir, 'dep.ts'))).toBe(true);
      replace('dep.ts', 'export const value = 2;\n');
      await vi.waitFor(() => { expect(starts()).toEqual(['started 1', 'started 2']); }, { timeout: 15_000, interval: 50 });
      // the same file replaced again: a watch on the file itself would have gone blind here
      replace('dep.ts', 'export const value = 3;\n');
      await vi.waitFor(() => { expect(starts()).toEqual(['started 1', 'started 2', 'started 3']); }, { timeout: 15_000, interval: 50 });
      // a new import is part of the graph after the restart it caused
      replace('more.ts', 'export const more = 10;\n');
      replace('dep.ts', `import { more } from './more.ts';\nexport const value = more;\n`);
      await vi.waitFor(() => { expect(starts().at(-1)).toBe('started 10'); }, { timeout: 15_000, interval: 50 });
      await vi.waitFor(() => { expect(run.files().has(join(dir, 'more.ts'))).toBe(true); }, { timeout: 15_000, interval: 50 });
      replace('more.ts', 'export const more = 11;\n');
      await vi.waitFor(() => { expect(starts().at(-1)).toBe('started 11'); }, { timeout: 15_000, interval: 50 });
      // a file in a watched folder that the service does not import restarts nothing
      const before = starts().length;
      appendFileSync(join(dir, 'notes.md'), 'not imported\n');
      replace('dep.ts', `import { more } from './more.ts';\nexport const value = more + 1;\n`);
      await vi.waitFor(() => { expect(starts().at(-1)).toBe('started 12'); }, { timeout: 15_000, interval: 50 });
      expect(starts().length).toBe(before + 1);
    } finally {
      await run.close();
    }
  }, 90_000);

  it('DEV3: a service that does not end after SIGTERM is killed after the grace, said as the bug it is, and started again', async () => {
    const dir = join(TMP, 'stuck');
    const log = join(TMP, 'stuck.log');
    mkdirSync(dir, { recursive: true });
    writeFileSync(log, '');
    writeFileSync(join(dir, 'dep.ts'), 'export const value = 1;\n');
    writeFileSync(join(dir, 'main.ts'), [`import { appendFileSync } from 'node:fs';`, `import { value } from './dep.ts';`, `appendFileSync(${JSON.stringify(log)}, \`started \${String(value)}\\n\`);`, `process.on('SIGTERM', () => undefined);`, 'setInterval(() => undefined, 60_000);', ''].join('\n'));
    const starts = (): string[] => readFileSync(log, 'utf8').split('\n').filter((l) => l !== '');
    const run = await devRun(join(dir, 'main.ts'), [], { root: ROOT, settleMs: 50, graceMs: 300 });
    try {
      await vi.waitFor(() => { expect(starts()).toEqual(['started 1']); }, { timeout: 15_000, interval: 50 });
      rmSync(join(dir, 'dep.ts'));
      writeFileSync(join(dir, 'dep.ts'), 'export const value = 2;\n');
      await vi.waitFor(() => { expect(starts()).toEqual(['started 1', 'started 2']); }, { timeout: 15_000, interval: 50 });
    } finally {
      await run.close();
    }
  }, 60_000);
});
