/** Expected files against what the run wrote. */
import { describe, expect, it } from 'vitest';
import type { StepRow } from '../../src/runs/api';
import { missingWord, outputsOf, pendingOf } from '../../src/runs/outputs';

const row = (o: Partial<StepRow>): StepRow => ({ key: 'm.s', name: 'Write spec', kind: 'agent', depth: 0, ...o });

describe('expected files', () => {
  it('to come before the step starts, being written while it runs, missing once it ended without it', () => {
    expect(outputsOf([row({ outputs: ['a.md'] })])[0]!.state).toBe('to-come');
    expect(outputsOf([row({ status: 'start', outputs: ['a.md'], made: [] })])[0]!.state).toBe('writing');
    expect(outputsOf([row({ status: 'done', outputs: ['a.md'], made: [] })])[0]!.state).toBe('missing');
    expect(outputsOf([row({ status: 'start', outputs: ['a.md'], made: ['a.md'] })])[0]!.state).toBe('made');
    expect(outputsOf([row({ status: 'skip', outputs: ['a.md'] })])[0]!.state).toBe('to-come');
  });
  it('a file several rows expect is made when any wrote it; the tile says what is missing', () => {
    const rows = [row({ status: 'done', outputs: ['x.md'], made: ['x.md'] }), row({ key: 'm.t', status: 'done', outputs: ['x.md', 'y.md'], made: [] })];
    expect(outputsOf(rows).map((o) => [o.path, o.state])).toEqual([['x.md', 'made'], ['y.md', 'missing']]);
    expect(pendingOf(rows).map((o) => o.path)).toEqual(['y.md']);
    expect(missingWord(rows)).toBe('1 file missing');
    expect(missingWord([rows[0]!])).toBeUndefined();
  });
});
