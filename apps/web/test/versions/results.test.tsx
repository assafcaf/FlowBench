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
import { loadResults, results, resultsChanged, retryResults, setResultsReader, watchResults, type ResultsEntry, type ResultSummary } from '../../src/store/results';
import { callOf, rateWords, ResultsCompare, ResultsSection, ResultsView, hasBuild } from '../../src/versions/Results';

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

  it('show each task side by side on one scale with its trials, all tasks shown but not compared, and a task one version never ran', () => {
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
    expect(html).toContain('Not run on v4');
    expect(html).toContain('May not differ');
    expect(html).toContain('· 100 trials');
    expect(html).toMatch(/data-call="none"><th scope="row">All tasks<\/th>/);
    expect(html).toContain('Not compared');
    expect(html).not.toContain('data-same-harness');
  });

  it('show shared results once when the two versions build one harness', () => {
    const s = summary(4, [task('a', 1, 2)]);
    const html = renderToStaticMarkup(<ResultsCompare n={4} s={s} was={3} w={{ ...s, version: 3 }} />);
    expect(html).toContain('data-same-harness');
    expect(html).not.toContain('data-call');
  });

  it('say on which version results ran an installed harness', () => {
    const html = renderToStaticMarkup(<ResultsCompare n={4} s={summary(4, [task('a', 1, 2)], OTHER)} was={3} w={summary(3, [task('a', 1, 2, { installed: 1 })])} />);
    expect(html).toContain('On v3, 1 of 1 result ran a harness installed');
  });

  it('with none on either, say how to record them', () => {
    expect(renderToStaticMarkup(<ResultsCompare n={4} s={summary(4, [], OTHER)} was={3} w={summary(3, [])} />)).toContain('No results yet on v4 or v3');
  });
});

describe("a version page's Results section", () => {
  const K = (n: number) => `p@${String(n)}`;
  const show = (entries: Record<string, ResultsEntry>, props: { n: number; runs: boolean; was?: number; wasRuns?: boolean }): string =>
    renderToStaticMarkup(<ResultsSection {...props} project="p" mine={entries[K(props.n)]} theirs={props.was === undefined ? undefined : entries[K(props.was)]} />);

  it('a version has results when it compiled once, even if it cannot run as kept now', () => {
    const v = (runnable: boolean, republish?: 'plan-unreadable' | 'does-not-compile') => ({ verdict: runnable ? { runnable, entries: [] } : { runnable, problems: [] }, ...(republish ? { republish } : {}) });
    expect([hasBuild(v(true)), hasBuild(v(false, 'plan-unreadable')), hasBuild(v(false, 'does-not-compile')), hasBuild(v(false))]).toEqual([true, true, true, false]);
  });

  it('says a version that never compiled has no results, and asks nothing for it', () => {
    expect(show({}, { n: 3, runs: false })).toContain('v3 never compiled, so nothing ran it and it has no results.');
  });

  it('reads, then shows a failure with Try again', () => {
    expect(show({}, { n: 3, runs: true })).toContain('data-results="reading"');
    const html = show({ [K(3)]: { state: 'failed', message: 'The Registry is down.' } }, { n: 3, runs: true });
    expect(html).toContain('Results of v3 could not be read: The Registry is down.');
    expect(html).toContain('Try again');
  });

  it("shows this version's own results when the one compared never compiled or could not be read", () => {
    const mine: ResultsEntry = { state: 'ok', summary: summary(4, [task('a', 1, 2)], OTHER) };
    let html = show({ [K(4)]: mine }, { n: 4, runs: true, was: 3, wasRuns: false });
    expect(html).toContain('v3 never compiled');
    expect(html).toContain('<th scope="row">a</th>');
    html = show({ [K(4)]: mine, [K(3)]: { state: 'failed', message: 'no' } }, { n: 4, runs: true, was: 3, wasRuns: true });
    expect(html).toContain('Results of v3 could not be read: no');
    expect(html).toContain('<th scope="row">a</th>');
  });

  it('compares the two when both are read', () => {
    const html = show({ [K(4)]: { state: 'ok', summary: summary(4, [task('a', 95, 100)], OTHER) }, [K(3)]: { state: 'ok', summary: summary(3, [task('a', 50, 100)]) } }, { n: 4, runs: true, was: 3, wasRuns: true });
    expect(html).toContain('data-call="better"');
  });
});

describe('the results store', () => {
  it('keeps the newest answer when an older ask answers last, says a failed read, and reads again on Try again', async () => {
    const answers: Array<{ go: (s: ResultSummary) => void; fail: (e: Error) => void }> = [];
    setResultsReader(() => new Promise((go, fail) => answers.push({ go, fail })));
    results.setState({ entries: {}, epoch: {}, asked: {} });
    const unwatch = watchResults('q', 1);
    const first = loadResults('q', 1);
    expect(results.getState().entries['q@1']).toEqual({ state: 'loading' });
    resultsChanged('q');
    await Promise.resolve(); // the change's one read
    expect(answers).toHaveLength(2);
    answers[1]?.go(summary(1, [task('new', 1, 1)]));
    answers[0]?.go(summary(1, [task('old', 1, 1)]));
    await first;
    await expect.poll(() => results.getState().entries['q@1']).toMatchObject({ state: 'ok', summary: { tasks: [{ task: 'new' }] } });
    resultsChanged('q');
    resultsChanged('q');
    await Promise.resolve();
    expect(answers).toHaveLength(3); // two events in one turn: one read
    answers[2]?.fail(Object.assign(new Error('There is no version 1 of q.'), { code: 'not_found' }));
    await expect.poll(() => results.getState().entries['q@1']).toEqual({ state: 'failed', message: 'this version or its project is no longer in the Registry.' });
    retryResults('q', 1);
    expect(results.getState().entries['q@1']).toEqual({ state: 'loading' });
    expect(answers).toHaveLength(4);
    answers[3]?.fail(new Error('down'));
    await expect.poll(() => results.getState().entries['q@1']).toEqual({ state: 'failed', message: 'down' });
    unwatch();
    resultsChanged('q');
    await Promise.resolve();
    expect(answers).toHaveLength(4); // no page shows it: not read
    retryResults('q', 1);
    answers[4]?.fail(Object.assign(new Error('v1 of q: refused'), { code: 'refused' }));
    await expect.poll(() => results.getState().entries['q@1']).toEqual({ state: 'failed', message: 'the Registry refused to answer.' });
  });
});
