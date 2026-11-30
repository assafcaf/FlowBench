import { describe, expect, it } from 'vitest';
import { composeQuery, dayGroups, dayLabel, rowTitle, runName } from '../../src/runs/history';
import { branchWord } from '../../src/runs/RunActions';
import { initialRuns, reduceRuns, runTitle } from '../../src/runs/store';
import type { RunSummary } from '../../src/runs/api';

const run = (o: Partial<RunSummary>): RunSummary => ({ rid: 'a-1', runId: '1', folder: '/r', folderName: 'r', command: '/feature', workflow: 'Feature', state: 'done', startedAt: '2026-11-30T08:00:00', open: 0, workflowId: 'main', ...o });

describe('run history on the Runs page', () => {
  it('names a run by its title, then "Feature #12"', () => {
    expect(runName(run({ n: 12 }))).toBe('Feature #12');
    expect(rowTitle(run({ n: 12, title: 'Add CSV export' }))).toBe('Add CSV export');
    expect(rowTitle(run({ n: 12 }))).toBe('Feature #12');
    expect(runTitle({ ...initialRuns(), runs: [run({ title: 'Add CSV export' })] }, 'a-1')).toBe('Add CSV export');
  });

  it('the state filter goes in front of the words', () => {
    expect(composeQuery('  csv ', 'failed')).toBe('is:failed csv');
    expect(composeQuery('', '')).toBe('');
  });

  it('groups by Today, Yesterday, Earlier this week, then month', () => {
    const now = Date.parse('2026-11-30T12:00:00');
    expect(dayLabel('2026-11-30T00:10:00', now)).toBe('Today');
    expect(dayLabel('2026-11-29T23:00:00', now)).toBe('Yesterday');
    expect(dayLabel('2026-11-25T10:00:00', now)).toBe('Earlier this week');
    expect(dayLabel('2026-10-03T10:00:00', now)).toMatch(/2026/);
    const g = dayGroups([run({ rid: 'x', startedAt: '2026-11-29T09:00:00' }), run({ rid: 'y', startedAt: '2026-11-30T09:00:00' }), run({ rid: 'z', startedAt: '2026-11-30T10:00:00' })], now);
    expect(g.map((x) => [x.label, x.rows.map((r) => r.rid)])).toEqual([
      ['Today', ['z', 'y']],
      ['Yesterday', ['x']],
    ]);
  });

  it('a removed run leaves the list, and the links to it go', () => {
    const s = { ...initialRuns(), runs: [run({ rid: 'a', restartedAs: 'b' }), run({ rid: 'b', restartOf: 'a' })], items: { a: [] } };
    const t = reduceRuns(s, { type: 'removed', rid: 'a' });
    expect(t.runs).toEqual([run({ rid: 'b' })]);
    expect(t.items).toEqual({});
  });

  it('says what a branch holds before it is deleted', () => {
    expect(branchWord({ name: 'flowbench/f-1', into: 'main', merged: false, pushed: false, current: true })).toBe('not merged into main · not pushed · checked out');
    expect(branchWord({ name: 'flowbench/f-1-x-1', into: 'flowbench/f-1', merged: true, pushed: false })).toBe('merged into flowbench/f-1 · not pushed');
  });
});
