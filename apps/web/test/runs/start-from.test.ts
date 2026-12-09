/** The Run dialog's "Start from" pick (ADR-0059 item 6): what the select holds, and which past runs it offers. */
import { describe, expect, it } from 'vitest';
import { startFromOf, startRunsOf, startsFromText } from '../../src/runs/dialogModel';
import type { RunSummary } from '../../src/runs/api';

const run = (rid: string, o: Partial<RunSummary> = {}): RunSummary => ({ rid, runId: rid, folder: '/repos/shop', folderName: 'shop', command: '/ship', workflow: 'Ship', workflowId: 'ship', branch: `flowbench/${rid}`, state: 'done', startedAt: '2026-12-07T10:00:00Z', open: 0, ...o });

describe('startFromOf', () => {
  it('reads the pick: the checked-out branch, another branch, or a past run', () => {
    expect(startFromOf('')).toBeUndefined();
    expect(startFromOf('b:feature/x')).toEqual({ branch: 'feature/x' });
    expect(startFromOf('r:run-3a283b11')).toEqual({ run: 'run-3a283b11' });
    expect(startFromOf('b:')).toBeUndefined();
    expect(startFromOf('r:')).toBeUndefined();
    expect(startFromOf('x:main')).toBeUndefined();
  });
});

describe('startsFromText (ADR-0059 amendment 1)', () => {
  it('names the branch and the short commit, or the commit alone', () => {
    expect(startsFromText({ commit: 'd596ffac0123456789abcdef0123456789abcdef', branch: 'feature/fleet' })).toBe('Starts from feature/fleet @ d596ffa');
    expect(startsFromText({ commit: 'd596ffac0123456789abcdef0123456789abcdef' })).toBe('Starts from d596ffa');
    expect(startsFromText(undefined)).toBeUndefined();
  });
});

describe('startRunsOf', () => {
  it("offers this repository's runs that have a branch, newest first, at most 10", () => {
    const runs = [
      run('a', { startedAt: '2026-12-07T09:00:00Z' }),
      run('b', { startedAt: '2026-12-07T11:00:00Z' }),
      run('other', { folder: '/repos/other' }),
      run('nobranch', { branch: undefined }),
      run('old', { imported: { from: 'studio', folder: '/repos/shop', lost: [] } }),
    ];
    expect(startRunsOf(runs, '/repos/shop').map((r) => r.rid)).toEqual(['b', 'a']);
    expect(startRunsOf(runs, undefined)).toEqual([]);
    const many = Array.from({ length: 12 }, (_, i) => run(`r${i}`, { startedAt: `2026-12-07T${String(10 + i).padStart(2, '0')}:00:00Z` }));
    expect(startRunsOf(many, '/repos/shop').map((r) => r.rid)).toEqual(['r11', 'r10', 'r9', 'r8', 'r7', 'r6', 'r5', 'r4', 'r3', 'r2']);
  });
});
