/** Expected files against what the run wrote. */
import { describe, expect, it } from 'vitest';
import type { StepRow } from '../../src/runs/api';
import { missingWord, outputsOf, pendingOf, unchangedWord } from '../../src/runs/outputs';

const row = (o: Partial<StepRow>): StepRow => ({ key: 'm.s', name: 'Write spec', kind: 'agent', depth: 0, ...o });

describe('expected files', () => {
  it('to come before the step starts, being written while it runs, missing once it ended without it', () => {
    expect(outputsOf([row({ outputs: ['a.md'] })])[0]!.state).toBe('to-come');
    expect(outputsOf([row({ status: 'start', outputs: ['a.md'], made: [] })])[0]!.state).toBe('writing');
    expect(outputsOf([row({ status: 'done', outputs: ['a.md'], made: [] })])[0]!.state).toBe('missing');
    expect(outputsOf([row({ status: 'start', outputs: ['a.md'], made: ['a.md'] })])[0]!.state).toBe('made');
    expect(outputsOf([row({ status: 'skip', outputs: ['a.md'] })])[0]!.state).toBe('to-come');
    // a check writes its report only when it fails
    expect(outputsOf([row({ kind: 'check', status: 'done', outputs: ['check-report.md'], made: [] })])).toEqual([]);
  });
  it('a file several rows expect is made when any wrote it; the tile says what is missing', () => {
    const rows = [row({ status: 'done', outputs: ['x.md'], made: ['x.md'] }), row({ key: 'm.t', status: 'done', outputs: ['x.md', 'y.md'], made: [] })];
    expect(outputsOf(rows).map((o) => [o.path, o.state])).toEqual([['x.md', 'made'], ['y.md', 'missing']]);
    expect(pendingOf(rows).map((o) => o.path)).toEqual(['y.md']);
    expect(missingWord(rows)).toBe('1 file missing');
    expect(missingWord([rows[0]!])).toBeUndefined();
  });
});

describe('expected files of a nested workflow and a stopped step', () => {
  it('a running nested workflow is not writing every file it may end with; its running step is', () => {
    const wf = row({ key: 'ship.build', kind: 'workflow', status: 'start', outputs: ['build-result.md', 'ruling.md'], made: [] });
    expect(outputsOf([wf]).map((o) => o.state)).toEqual(['to-come', 'to-come']);
    const inner = row({ key: 'build.rule', kind: 'agent', depth: 1, status: 'start', outputs: ['ruling.md'], made: [] });
    expect(pendingOf([wf, inner]).map((o) => [o.path, o.state])).toEqual([['build-result.md', 'to-come'], ['ruling.md', 'writing']]);
  });
  it('a step the run stopped in writes nothing', () => {
    expect(outputsOf([row({ status: 'start', stopped: true, outputs: ['a.md'], made: [] })])[0]!.state).toBe('to-come');
  });
});

describe('an output its step left as it was (ADR-0051 amendment 1)', () => {
  it('is made, and says since when its content is unchanged', () => {
    const rows = [row({ status: 'done', outputs: ['a.md', 'b.md', 'c.md'], made: ['a.md', 'b.md', 'c.md'], unchanged: [{ path: 'a.md' }, { path: 'b.md', since: 2 }] })];
    expect(outputsOf(rows).map((o) => [o.path, o.state, o.unchanged ? unchangedWord(o.unchanged) : ''])).toEqual([
      ['a.md', 'made', 'unchanged since before this step'],
      ['b.md', 'made', 'unchanged since try 2'],
      ['c.md', 'made', ''],
    ]);
    expect(missingWord(rows)).toBeUndefined();
  });
});
