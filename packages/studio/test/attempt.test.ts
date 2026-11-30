/** A path numbered per attempt names its latest attempt on disk, never the bare `{attempt}`. */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { attemptOf, withMade } from '../src/runs/manager.js';

describe('{attempt} in an output path', () => {
  const repo = mkdtempSync(join(tmpdir(), 'fb-attempt-'));
  const dir = join(repo, '.work/runs/r1');
  mkdirSync(dir, { recursive: true });
  it('attempt 1 before any was written', () => {
    expect(attemptOf([repo], '.work/runs/r1/recut-only-{attempt}.md')).toBe('.work/runs/r1/recut-only-1.md');
    expect(attemptOf([repo], '.work/none/x-<attempt>.md')).toBe('.work/none/x-1.md');
    expect(attemptOf([repo], 'plain.md')).toBe('plain.md');
  });
  it('the latest attempt once written, and the step counts it as made', () => {
    writeFileSync(join(dir, 'recut-only-1.md'), 'a');
    writeFileSync(join(dir, 'recut-only-2.md'), 'b');
    writeFileSync(join(dir, 'recut-only-x.md'), 'c');
    expect(attemptOf([repo], '.work/runs/r1/recut-only-{attempt}.md')).toBe('.work/runs/r1/recut-only-2.md');
    const [s] = withMade({ folder: repo, startedAt: new Date().toISOString() }, [{ key: 'b.recut', name: 'Recut', kind: 'agent', depth: 1, status: 'done', outputs: ['.work/runs/r1/recut-only-{attempt}.md'] }]);
    expect(s!.outputs).toEqual(['.work/runs/r1/recut-only-2.md']);
    expect(s!.made).toEqual(['.work/runs/r1/recut-only-2.md']);
  });
});
