/** import/0, the proposed imported-run log (docs/cutover-spec.md §6: CONV3). */
import { describe, expect, it } from 'vitest';
import { IMPORT_CONTRACT, IMPORT_LIMITS, ImportPart, checkImported, checkImportedLine, isImportedStart } from '../src/index.js';

const AT = '2026-12-02T10:00:00.000Z';
const run = {
  type: 'RunImported',
  contract: IMPORT_CONTRACT,
  runId: 'imported-a1b2c3-r1',
  from: { kind: 'folder', rid: 'a1b2c3-r1', runId: 'r1', folder: '/r' },
  workflow: 'w',
  workflowId: 'w',
  command: '',
  plan: { compiled: false, why: 'no definition' },
  startedAt: '2026-01-05T10:00:00Z',
  end: 'unfinished',
  steps: [],
  items: [],
  lines: 1,
  lost: [],
};
const chunk = { type: 'ImportedLines', from: 0, lines: [{ at: '2026-01-05T10:00:00Z', kind: 'milestone', text: 'run started' }] };

describe('import/0 (CONV3)', () => {
  it('CONV3: a whole imported log is proven: RunImported first, its lines in order, as many as it said', () => {
    const r = checkImported([
      { ...run, seq: 1, at: AT },
      { ...chunk, seq: 2, at: AT },
    ]);
    expect(r.ok && r.value.lines).toHaveLength(1);
    expect(checkImported([]).ok).toBe(false);
    expect(checkImported([null]).ok).toBe(false);
    expect(checkImported([{ ...chunk, seq: 1, at: AT }]).ok).toBe(false);
    expect(checkImported([{ ...run, seq: 1, at: AT }]).ok).toBe(false);
    expect(checkImported([{ ...run, runId: 'a b', seq: 1, at: AT }]).ok).toBe(false);
    expect(isImportedStart(run)).toBe(true);
    // a log written at import/0, before plans pinned tool servers, stays readable (ADR-0047)
    expect(checkImported([{ ...run, contract: 'import/0', seq: 1, at: AT }, { ...chunk, seq: 2, at: AT }]).ok).toBe(true);
  });

  it('CONV3: a part names its run and where it starts, within the bounds', () => {
    expect(ImportPart.safeParse({ runId: 'imported-x', from: 1, events: [run], last: true }).success).toBe(true);
    expect(ImportPart.safeParse({ runId: 'imported-x', from: 0, events: [run], last: true }).success).toBe(false);
    expect(ImportPart.safeParse({ runId: 'imported-x', from: 1, events: [], last: true }).success).toBe(false);
    expect(IMPORT_LIMITS.lines % IMPORT_LIMITS.chunk).toBe(0);
  });

  it('one stored line of an imported run is proven alone, with its place in the log', () => {
    expect(checkImportedLine({ ...chunk, seq: 2, at: AT })).toEqual({ ok: true, value: { ...chunk, seq: 2, at: AT } });
    expect(checkImportedLine(null)).toMatchObject({ ok: false, error: { message: 'An imported line is an object.' } });
    expect(checkImportedLine({ ...chunk, seq: 0, at: AT }).ok).toBe(false);
    expect(checkImportedLine({ ...chunk, type: 'StepStarted', seq: 2, at: AT }).ok).toBe(false);
  });
});
