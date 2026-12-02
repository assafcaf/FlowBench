/** The words the view makes (docs/run-view-spec.md RV8, RV11, RV14, RV16, RV19). */
import { describe, expect, it } from 'vitest';
import { answerLabel, copyLabel, outputPaths, shown, sumTokens } from '../src/words.js';
import { agent, drive, foldAll, planOf, present } from './support.js';

describe('RV14 a row lists the outputs its step writes, with the run values in', () => {
  it('RV14: {run}, {item} and {copy} are filled; an item lists its own files, the step the shared ones; a path still holding a placeholder is left out', () => {
    const paths = ['.work/runs/{run}/a.md', '.work/runs/{run}/a-{item}.md', 'copies/{copy}/b.md', 'x-{attempt}.md', '.work/runs/{run}/a.md'];
    expect(outputPaths(paths, { run: 'r1' })).toEqual(['.work/runs/r1/a.md']);
    expect(outputPaths(paths, { run: 'r1', item: 2 })).toEqual(['.work/runs/r1/a-2.md']);
    expect(outputPaths(paths, { run: 'r1', copy: '2-1' })).toEqual(['.work/runs/r1/a.md', 'copies/2-1/b.md']);
  });
});

describe('RV16 a copy is named by its item', () => {
  it('RV16: an item with an id gives label and title; one without keeps its number and the text as title; none gives the number', () => {
    expect(copyLabel('- [x] #12. Fix the login', '3')).toEqual({ label: '#12', title: 'Fix the login' });
    expect(copyLabel('* Owls of the north', '3')).toEqual({ label: '3', title: 'Owls of the north' });
    expect(copyLabel('  ', '4')).toEqual({ label: '4' });
    expect(copyLabel(undefined, '5')).toEqual({ label: '5' });
  });
});

describe('RV8 tokens', () => {
  it('RV8: cache reads and writes are summed apart and counted in the total; none gives none', () => {
    expect(sumTokens([{ input: 1, output: 2, cacheWrite: 4 }, { input: 1, output: 0, cacheRead: 3 }])).toEqual({ input: 2, output: 2, cacheRead: 3, cacheWrite: 4, total: 11 });
    expect(sumTokens([])).toBeUndefined();
  });
});

describe('RV19 gate words', () => {
  it('RV19: an answer reads as a label; evidence files of one name are told apart by their folders', () => {
    expect(answerLabel('needs_more-work')).toBe('Needs more work');
    expect(shown(['a/x.md', 'b/x.md', 'y.md', 'y.md'])).toEqual([
      { path: 'a/x.md', name: 'a/x.md' },
      { path: 'b/x.md', name: 'b/x.md' },
      { path: 'y.md', name: 'y.md' },
    ]);
    expect(shown(['/r/x.md', 'r/x.md'])).toEqual([
      { path: '/r/x.md', name: '/r/x.md' },
      { path: 'r/x.md', name: 'r/x.md' },
    ]);
  });
});

describe('RV11 a row says when its step started and ended', () => {
  it('RV11: startedAt when it was made ready, endedAt when it was done; a row at work has no end', async () => {
    const d = await drive(planOf([agent('design')], [['design']]));
    const ready = present(d.log.find((e) => e.type === 'InstanceReady' && e.inst === 'main:design'), 'ready');
    const done = present(d.log.find((e) => e.type === 'InstanceDone' && e.inst === 'main:design'), 'done');
    const v = foldAll(d.log).view().run;
    expect(v.steps.find((s) => s.key === 'main.design')).toMatchObject({ startedAt: ready.at, endedAt: done.at });
    const mid = foldAll(d.log.slice(0, d.log.indexOf(done))).view().run;
    expect(mid.steps.find((s) => s.key === 'main.design')?.endedAt).toBeUndefined();
  });
});
