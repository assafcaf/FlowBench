import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { keepWhole } from '../src/server.js';

/** Rewrites `file` while reading it back, many times at once; answers the reads that saw a part. */
async function torn(write: (file: string, text: string) => Promise<void>): Promise<number> {
  // (a plain writeFile tears reads here every time: the race this guards)
  const dir = join(mkdtempSync(join(tmpdir(), 'fb-keep-')), 'overlays');
  mkdirSync(dir);
  const file = join(dir, 'h.json');
  const text = JSON.stringify(Array.from({ length: 2000 }, (_, i) => ({ op: 'write', path: `.claude/agents/a${String(i)}.md`, content: 'x'.repeat(40) })));
  await write(file, text);
  let bad = 0;
  await Promise.all(
    Array.from({ length: 40 }, async () => {
      for (let i = 0; i < 10; i++) {
        await write(file, text);
        const read = await readFile(file, 'utf8');
        if (read !== text) bad += 1;
      }
    }),
  );
  return bad;
}

describe('the harness file the runs of one version share (ADR-0056)', () => {
  it('a reader sees the whole harness while other runs write it again, and no part is left behind', async () => {
    expect(await torn(keepWhole)).toBe(0);
    const dir = join(mkdtempSync(join(tmpdir(), 'fb-keep-')), 'overlays');
    await keepWhole(join(dir, 'a.json'), '[]');
    // one changed by hand is made whole again by the next run that keeps it
    writeFileSync(join(dir, 'a.json'), '[{"op":"write"}]');
    await keepWhole(join(dir, 'a.json'), '[]');
    expect(readFileSync(join(dir, 'a.json'), 'utf8')).toBe('[]');
    expect(readdirSync(dir)).toEqual(['a.json']);
  });
});
