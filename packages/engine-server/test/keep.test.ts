import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { keepWhole } from '../src/server.js';

const overlays = (): string => {
  const dir = join(mkdtempSync(join(tmpdir(), 'fb-keep-')), 'overlays');
  mkdirSync(dir);
  return dir;
};

describe('the harness file the runs of one version share (ADR-0056)', () => {
  it('a reader sees the whole harness while other runs of its version start, and no part is left behind', async () => {
    // (a plain writeFile here tore reads every time: the race this guards)
    const dir = overlays();
    const file = join(dir, 'h.json');
    const text = JSON.stringify(Array.from({ length: 2000 }, (_, i) => ({ op: 'write', path: `.claude/agents/a${String(i)}.md`, content: 'x'.repeat(40) })));
    let bad = 0;
    await Promise.all(
      Array.from({ length: 40 }, async () => {
        for (let i = 0; i < 10; i++) {
          await keepWhole(file, text);
          if ((await readFile(file, 'utf8')) !== text) bad += 1;
        }
      }),
    );
    expect(bad).toBe(0);
    expect(readdirSync(dir)).toEqual(['h.json']);
  });

  it('is written once: a file that exists is never written again', async () => {
    const dir = overlays();
    const file = join(dir, 'h.json');
    writeFileSync(file, '[]');
    await keepWhole(file, '[{"op":"write"}]', () => Promise.reject(new Error('no write may happen')));
    expect(readFileSync(file, 'utf8')).toBe('[]');
  });

  it('a first write that loses its rename to a racing one (EPERM on Windows) is that write; with no file there, the failure is said', async () => {
    const dir = overlays();
    const file = join(dir, 'h.json');
    const lost = (from: string, to: string): Promise<void> => {
      writeFileSync(to, readFileSync(from, 'utf8'));
      return Promise.reject(Object.assign(new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`), { code: 'EPERM' }));
    };
    await keepWhole(file, '[]', lost);
    expect(readFileSync(file, 'utf8')).toBe('[]');
    expect(readdirSync(dir)).toEqual(['h.json']);
    const other = join(dir, 'g.json');
    await expect(keepWhole(other, '[]', () => Promise.reject(new Error('EACCES: permission denied')))).rejects.toThrow('EACCES');
    expect(readdirSync(dir)).toEqual(['h.json']);
  });
});
