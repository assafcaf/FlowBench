/**
 * Results on a version (ADR-0064, FLOW-167): a version's page shows each task's rate with its 95%
 * interval, trials and cost per trial; compared with another version, a task is better or worse
 * only when the two intervals do not overlap. The numbers are the Registry's: here they are made
 * with contracts' `successInterval`, as the Registry makes them. (Reading them again when a result
 * is recorded elsewhere: test/registry/follow.test.ts.)
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { successInterval } from '@flowbench/contracts';
import type { ResultSummary } from '../../src/store/results';
import { callOf, rateWords, ResultsCompare, ResultsView } from '../../src/versions/Results';

const PIN = `sha256:${'1'.repeat(64)}`;
const OTHER = `sha256:${'2'.repeat(64)}`;
const task = (name: string, successes: number, trials: number, more: Partial<ResultSummary['tasks'][number]> = {}) => ({ task: name, installed: 0, records: 1, trials, successes, ...successInterval(successes, trials), ...more });
const summary = (version: number, tasks: ResultSummary['tasks'], harness = PIN): ResultSummary => {
  const trials = tasks.reduce((n, t) => n + t.trials, 0);
  const successes = tasks.reduce((n, t) => n + t.successes, 0);
  return { project: 'p', version, harness, tasks, ...(tasks.length ? { all: { records: tasks.length, trials, successes, ...successInterval(successes, trials) } } : {}) };
};

describe("a version's results", () => {
  it('are a row per task: the rate on its interval, trials and cost per trial, then all tasks', () => {
    const html = renderToStaticMarkup(<ResultsView s={summary(3, [task('sort the list', 30, 40, { tokens: { total: 120_000, trials: 40 }, usd: { total: 2, trials: 40 } }), task('parse the date', 5, 10)])} />);
    expect(html).toContain('<th scope="row">sort the list</th>');
    expect(html).toContain(`aria-label="${rateWords({ ...successInterval(30, 40), trials: 40 })}"`);
    expect(html).toContain('3,000 tokens · $0.050 a trial');
    expect(html).toContain('<th scope="row">All tasks</th>');
    expect(html).not.toContain('data-installed');
  });

  it('say how many ran an installed harness, which FlowBench could not check', () => {
    const html = renderToStaticMarkup(<ResultsView s={summary(3, [task('t', 1, 2, { installed: 1 })])} />);
    expect(html).toContain('data-installed="1"');
    expect(html).not.toContain('All tasks');
  });

  it('with none, say how to record them', () => {
    expect(renderToStaticMarkup(<ResultsView s={summary(3, [])} />)).toContain('No results yet');
  });

  it('speak a rate with its interval and its trials', () => {
    expect(rateWords({ rate: 0.75, low: 0.3, high: 0.954, trials: 1 })).toBe('75%, 95% interval 30%–95%, over 1 trial');
  });
});

describe('two versions compared by results', () => {
  it('call a task better or worse only when the intervals do not overlap', () => {
    const r = (s: number, t: number) => ({ ...successInterval(s, t), trials: t });
    expect(callOf(r(95, 100), r(50, 100))).toBe('better');
    expect(callOf(r(50, 100), r(95, 100))).toBe('worse');
    expect(callOf(r(3, 4), r(2, 4))).toBe('unclear');
    expect(callOf(r(1, 1), undefined)).toBe('only-new');
    expect(callOf(undefined, r(1, 1))).toBe('only-old');
  });

  it('show each task side by side on one scale, with all tasks, and a task one version never ran', () => {
    const now = summary(4, [task('a', 95, 100), task('b', 3, 4), task('new', 1, 1)], OTHER);
    const was = summary(3, [task('a', 50, 100), task('b', 2, 4), task('gone', 1, 2)]);
    const html = renderToStaticMarkup(<ResultsCompare n={4} s={now} was={3} w={was} />);
    for (const [t, call] of [
      ['a', 'better'],
      ['b', 'unclear'],
      ['gone', 'only-old'],
      ['new', 'only-new'],
    ])
      expect(html).toMatch(new RegExp(`data-call="${call}"><th scope="row">${t}</th>`));
    expect(html).toContain('Not run on v3');
    expect(html).toContain('May not differ');
    expect(html).toContain('<th scope="row">All tasks</th>');
    expect(html).not.toContain('data-same-harness');
  });

  it('say when the two versions build one harness and so share their results', () => {
    const s = summary(4, [task('a', 1, 2)]);
    expect(renderToStaticMarkup(<ResultsCompare n={4} s={s} was={3} w={{ ...s, version: 3 }} />)).toContain('data-same-harness');
  });

  it('with none on either, say how to record them', () => {
    expect(renderToStaticMarkup(<ResultsCompare n={4} s={summary(4, [])} was={3} w={summary(3, [])} />)).toContain('No results yet on v4 or v3');
  });
});
