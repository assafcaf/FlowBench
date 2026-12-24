/**
 * A version run as a set of trials (ADR-0069): the version's page shows each set from the person's
 * runs (done, otherwise, still running, what a run spent), and the result a set would record is the
 * person's: its trials, the successes they give, its cost only when every run reported one.
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { RunSummary } from '../../src/runs/api';
import { resultOf, spentOf, trialSets, trialWords } from '../../src/versions/trials';
import { TrialSetsView, recordKey, setWords } from '../../src/versions/TrialSets';
import { TrialsRow } from '../../src/runs/LaunchRows';

let at = 0;
const run = (index: number, state: RunSummary['state'], more: Partial<RunSummary> = {}): RunSummary => ({
  rid: `r-${String(index)}-${String((at += 1))}`,
  runId: `run-${String(index)}`,
  folder: '/x',
  folderName: 'x',
  command: '/go',
  workflow: 'Go',
  workflowId: 'go',
  state,
  startedAt: `2026-12-24T10:0${String(index)}:00Z`,
  open: 0,
  project: 'p',
  version: 3,
  trial: { set: 'set-a', index, of: 4 },
  ...more,
});
const tok = (input: number, output: number, cacheWrite?: number, cacheRead?: number) => ({ input, output, total: input + output, ...(cacheWrite !== undefined ? { cacheWrite } : {}), ...(cacheRead !== undefined ? { cacheRead } : {}) });

describe('the sets of trials of a version', () => {
  it('count the runs of each set: done, otherwise, still running; a set is through when every run of it is', () => {
    const runs = [run(2, 'failed', { tokens: tok(100, 50) }), run(1, 'done', { tokens: tok(10, 10, 5, 999) }), run(3, 'running'), run(4, 'done', { tokens: tok(300, 0) }), run(1, 'done', { trial: { set: 'set-b', index: 1, of: 2 }, startedAt: '2026-12-24T11:00:00Z' }), run(2, 'stopped', { trial: { set: 'set-b', index: 2, of: 2 } }), run(1, 'done', { trial: undefined }), run(1, 'done', { version: 2 }), run(1, 'done', { project: 'q' })];
    const [b, a] = trialSets(runs, 'p', 3);
    expect(b).toMatchObject({ set: 'set-b', of: 2, done: 1, other: 1, running: 0, through: true });
    expect(b?.spent).toBeUndefined();
    expect(a).toMatchObject({ set: 'set-a', of: 4, done: 2, other: 1, running: 1, through: false });
    expect(a?.runs.map((r) => r.trial?.index)).toEqual([1, 2, 3, 4]);
    // cache reads are not spent, cache writes are; the median of an even count is the middle two's mean
    expect(a?.spent).toEqual({ least: 25, median: 150, most: 300, total: 475, runs: 3 });
    // a run deleted from a set does not hold it back: the rest are through
    expect(trialSets(runs.filter((r) => r.trial?.index !== 4 || r.trial.set !== 'set-a').map((r) => (r.state === 'running' ? { ...r, state: 'done' as const } : r)), 'p', 3)[1]).toMatchObject({ through: true, of: 4 });
    // waiting on the person is not through
    expect(trialSets([run(1, 'done'), run(2, 'needs-you')], 'p', 3)[0]).toMatchObject({ running: 1, through: false });
  });

  it('say a set in words, and name a trial', () => {
    const [a] = trialSets([run(1, 'done'), run(2, 'cancelled'), run(3, 'running')], 'p', 3);
    expect(setWords(a!)).toBe('1 done · 1 ended otherwise · 1 not through yet · 1 run deleted');
    expect(recordKey('set-a')).toBe('trial-result:set-a');
    expect(trialWords({ index: 2, of: 5 })).toBe('Trial 2 of 5');
    expect(spentOf(undefined)).toBeUndefined();
  });

  it('record what the person gave: the set size as trials, their successes, the cost only when every run reported one', () => {
    const all = trialSets([run(1, 'done', { tokens: tok(1, 1) }), run(2, 'failed', { tokens: tok(2, 2) }), run(3, 'done', { tokens: tok(3, 3) }), run(4, 'done', { tokens: tok(4, 4) })], 'p', 3)[0]!;
    expect(resultOf(all, 'p', 3, ' sort the list ', 2, 'https://x/#/v')).toEqual({ project: 'p', version: 3, task: 'sort the list', trials: 4, successes: 2, cost: { tokens: 20 }, link: 'https://x/#/v' });
    const some = trialSets([run(1, 'done', { tokens: tok(1, 1) }), run(2, 'done')], 'p', 3)[0]!;
    expect(resultOf(some, 'p', 3, 't', 2)).toEqual({ project: 'p', version: 3, task: 't', trials: 4, successes: 2 });
  });

  it('show on the version page with each trial linked, and Record as a result only once the set is through', () => {
    const sets = trialSets([run(1, 'done', { tokens: tok(10, 0) }), run(2, 'failed', { tokens: tok(30, 0) }), run(3, 'done', { tokens: tok(20, 0) }), run(4, 'running')], 'p', 3);
    const html = renderToStaticMarkup(<TrialSetsView sets={sets} project="p" n={3} workflow="Go" />);
    expect(html).toContain('Set of 4 trials');
    expect(html).toContain('2 done · 1 ended otherwise · 1 not through yet');
    expect(html).toContain('A run spent 10 tokens at least, 20 tokens in the middle, 30 tokens at most.');
    expect(html).toContain('>Trial 2 of 4</a>');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Record as a result/);
    const done = trialSets([run(1, 'done'), run(2, 'done'), run(3, 'done'), run(4, 'failed')], 'p', 3);
    expect(renderToStaticMarkup(<TrialSetsView sets={done} project="p" n={3} workflow="Go" />)).not.toMatch(/disabled=""[^>]*>Record as a result/);
    expect(renderToStaticMarkup(<TrialSetsView sets={[]} project="p" n={3} workflow="Go" />)).toBe('');
  });
});

describe('the Run dialog', () => {
  it('runs once unless the person asks for more, and says what a set of trials is', () => {
    expect(renderToStaticMarkup(<TrialsRow times={1} onChange={() => undefined} />)).not.toContain('set of trials');
    // while the run starts, the count stays as it is
    expect(renderToStaticMarkup(<TrialsRow times={2} disabled onChange={() => undefined} />).match(/disabled=""/g)).toHaveLength(3);
    const html = renderToStaticMarkup(<TrialsRow times={3} onChange={() => undefined} />);
    expect(html).toContain('Times to run');
    expect(html).toContain('3 runs start together, each on its own branch, as one set of trials.');
  });
});
