/** How the engine tells an output was written this try (bug: a worktree's checkout counted as written). */
import { mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { asksSomething } from '../src/runs/drive.js';
import { oneAtATime, stamp, unwritten } from '../src/runs/engine-io.js';

describe('an output written this try', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fb-out-'));
  const file = join(dir, 'colour.md');

  it('a file the checkout brought in, untouched, is not written, however new its mtime', () => {
    writeFileSync(file, 'red\n');
    const was = stamp(file)!;
    expect(unwritten(stamp(file), was)).toBe(true);
  });

  it('a changed file is written; so is one rewritten with the same words (a newer mtime)', () => {
    writeFileSync(file, 'red\n');
    const was = stamp(file)!;
    writeFileSync(file, 'blue\n');
    expect(unwritten(stamp(file), was)).toBe(false);
    writeFileSync(file, 'red\n');
    const t = new Date(was.m + 5000);
    utimesSync(file, t, t);
    expect(unwritten(stamp(file), was)).toBe(false);
  });

  it('a file not there at the start counts once it is there and not empty', () => {
    const f = join(dir, 'new.md');
    expect(unwritten(stamp(f), null)).toBe(true);
    writeFileSync(f, '');
    expect(unwritten(stamp(f), null)).toBe(true);
    writeFileSync(f, 'x');
    expect(unwritten(stamp(f), null)).toBe(false);
  });

  it('a record from before keeps the mtime rule', () => {
    writeFileSync(file, 'red\n');
    const cur = stamp(file)!;
    expect(unwritten(cur, undefined, cur.m + 1)).toBe(true);
    expect(unwritten(cur, undefined, cur.m - 1)).toBe(false);
  });
});

describe('a turn that asks', () => {
  it('a question followed by a closing line still reads as a question', () => {
    expect(asksSomething('Which fruit should they be about?\n\n1. Apple\n2. Banana\n3. Cherry\n\nOnce you pick one, I\'ll write it down.')).toBe(true);
    expect(asksSomething('Which colour should I use? Once you answer, I\'ll rewrite colour.md.')).toBe(true);
    expect(asksSomething('I looked at the repo and wrote nothing.')).toBe(false);
    expect(asksSomething('See https://x.test/a?b=1 for the list.')).toBe(false);
  });
});

describe('git moves in one repo', () => {
  it('run one at a time, in the order asked, even when one fails; other repos are not held up', async () => {
    const log: string[] = [];
    const move = (name: string, ms: number, fail = false) => async () => {
      log.push(`${name} start`);
      await new Promise((r) => setTimeout(r, ms));
      log.push(`${name} end`);
      if (fail) throw new Error(name);
      return name;
    };
    const a = oneAtATime('/repo', move('a', 30, true));
    const b = oneAtATime('/repo', move('b', 5));
    const c = oneAtATime('/other', move('c', 5));
    await expect(a).rejects.toThrow('a');
    expect(await b).toBe('b');
    expect(await c).toBe('c');
    expect(log.indexOf('b start')).toBeGreaterThan(log.indexOf('a end'));
    expect(log.indexOf('c end')).toBeLessThan(log.indexOf('a end'));
  });
});
