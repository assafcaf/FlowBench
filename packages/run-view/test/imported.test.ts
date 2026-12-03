/** An imported run's page (docs/cutover-spec.md §6, "Converting old runs": CONV3, CONV5, CONV6). */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { IMPORT_CONTRACT, isImportedStart, type RunImported } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { RunFold, RunViewFault, UNFINISHED, importedView } from '../src/index.js';

const PLAN: unknown = JSON.parse(readFileSync(fileURLToPath(new URL('../../../examples/dogfood/mini.runplan.json', import.meta.url)), 'utf8'));
const AT = '2026-12-02T10:00:00.000Z';

function imported(over: Partial<RunImported> = {}): RunImported {
  return {
    type: 'RunImported',
    contract: IMPORT_CONTRACT,
    runId: 'imported-a1b2c3-r1',
    from: { kind: 'studio', rid: 'a1b2c3-r1', runId: 'r1', folder: '/repos/notes' },
    repo: 'notes',
    workflow: 'Mini',
    workflowId: 'main',
    command: '/mini',
    plan: { compiled: true, plan: PLAN as never },
    startedAt: '2026-01-05T10:00:00Z',
    endedAt: '2026-01-05T10:05:02Z',
    end: 'done',
    result: 'success',
    steps: [
      { key: 'main.write', name: 'Write note', kind: 'agent', depth: 0, status: 'done', startedAt: '2026-01-05T10:00:02Z', endedAt: '2026-01-05T10:03:00Z' },
      { key: 'main.ok', name: 'Approve note', kind: 'gate', depth: 0, status: 'done', gate: { decision: 'approve', comment: 'ok' }, tries: { k: 1, max: 3, loop: 'main.fix' } },
      { key: 'main.done', name: 'Done', kind: 'end', depth: 0, gate: { decision: 'go' } },
    ],
    items: [
      { id: 'i1', kind: 'gate', key: 'main.ok', step: 'Approve note', question: 'Right?', answers: [{ id: 'approve', label: 'Approve' }], since: '2026-01-05T10:03:01Z', answered: { answer: 'approve', label: 'Approve', comment: 'ok', at: '2026-01-05T10:05:00Z', by: 'you' } },
      { id: 'i0', kind: 'halt', question: 'Stuck', answers: [], since: '2026-01-05T10:01:00Z', answered: { answer: 'retry', label: 'Retry', at: '2026-01-05T10:02:00Z', by: 'elsewhere' } },
      { id: 'i2', kind: 'question', question: 'Which?', answers: [], since: '2026-01-05T10:04:00Z' },
      { id: 'i3', kind: 'question', question: 'Same time?', answers: [], since: '2026-01-05T10:04:00Z' },
    ],
    costUsd: 0.5,
    tokens: { input: 1, output: 2, total: 3, cacheRead: 4, cacheWrite: 5 },
    project: 'notes',
    version: 3,
    harnessHash: 'abc',
    title: 'Bees',
    request: 'Bees, please',
    n: 7,
    restartOf: 'x',
    restartedAs: 'y',
    continues: 'z',
    continuedAs: 'w',
    lines: 2,
    lost: ['2 talks beside the run are not carried.'],
    ...over,
  };
}

const LINES = { type: 'ImportedLines', from: 0, lines: [{ at: '2026-01-05T10:01:00Z', kind: 'tool', text: 'Write note.md', ok: true, tool: 'Write', lane: 'd-main.write', by: 'writer' }, { at: '2026-01-05T10:02:00Z', kind: 'text', text: 'Done.' }] };
const log = (run: RunImported, ...rest: unknown[]): unknown[] => [{ ...run, seq: 1, at: AT }, ...rest.map((e, i) => ({ ...(e as object), seq: i + 2, at: AT }))];

describe('an imported run (CONV3, CONV5, CONV6)', () => {
  it('CONV5: RunFold refuses an imported log; the first line tells a client which page reads it', () => {
    const f = new RunFold();
    const line = log(imported())[0];
    expect(isImportedStart(line)).toBe(true);
    expect(isImportedStart({ type: 'RunStarted' })).toBe(false);
    expect(isImportedStart(null)).toBe(false);
    expect(() => {
      f.apply(line);
    }).toThrow(RunViewFault);
  });

  it('CONV5: its page is marked imported, nothing on it is open, and a question left unanswered is expired', () => {
    const { run, lines } = importedView(log(imported(), LINES));
    expect(run).toMatchObject({
      rid: 'imported-a1b2c3-r1',
      runId: 'imported-a1b2c3-r1',
      folder: 'notes',
      folderName: 'notes',
      command: '/mini',
      workflow: 'Mini',
      workflowId: 'main',
      state: 'done',
      open: 0,
      startedAt: '2026-01-05T10:00:00Z',
      endedAt: '2026-01-05T10:05:02Z',
      lanes: [],
      files: [],
      request: 'Bees, please',
      lastEventAt: '2026-01-05T10:02:00Z',
      tokens: { input: 1, output: 2, total: 3, cacheRead: 4, cacheWrite: 5 },
      imported: { from: 'studio', folder: '/repos/notes', lost: ['2 talks beside the run are not carried.'] },
    });
    expect(run.items.map((x) => [x.id, x.expired === true, x.answered?.by])).toEqual([
      ['i2', true, undefined],
      ['i3', true, undefined],
      ['i1', false, 'you'],
      ['i0', false, 'elsewhere'],
    ]);
    expect(run.items[2]?.answered?.comment).toBe('ok');
    expect(run.steps[1]).toMatchObject({ gate: { decision: 'approve', comment: 'ok' }, tries: { k: 1, max: 3, loop: 'main.fix' } });
    expect(run.steps[2]?.gate).toEqual({ decision: 'go' });
    expect(lines).toEqual([
      { at: '2026-01-05T10:01:00Z', kind: 'tool', text: 'Write note.md', ok: true, tool: 'Write', lane: 'd-main.write', by: 'writer' },
      { at: '2026-01-05T10:02:00Z', kind: 'text', text: 'Done.' },
    ]);
  });

  it('CONV5: an unfinished run reads stopped and says it cannot go on; with no plan the page says why', () => {
    const { endedAt: _e, request: _r, tokens: _t, costUsd: _c, project: _p, version: _v, harnessHash: _h, title: _ti, n: _n, restartOf: _ro, restartedAs: _ra, continues: _co, continuedAs: _ca, result: _re, repo: _rp, ...rest } = imported();
    const bare: RunImported = { ...rest, end: 'unfinished', plan: { compiled: false, why: 'no definition' }, lines: 0, steps: [], items: [], from: { kind: 'folder', rid: 'a1b2c3-r1', runId: 'r1', folder: '/repos/notes/' } };
    const { run, lines } = importedView(log(bare));
    expect(run.state).toBe('stopped');
    expect(run.note).toBe(UNFINISHED);
    expect(run.endedAt).toBeUndefined();
    expect(run.folder).toBe('/repos/notes/');
    expect(run.folderName).toBe('notes');
    expect(run.imported).toEqual({ from: 'folder', folder: '/repos/notes/', lost: ['2 talks beside the run are not carried.'], plan: 'no definition' });
    expect(lines).toEqual([]);
    const noted = importedView(log({ ...bare, note: 'tests failed' })).run;
    expect(noted.note).toBe(`${UNFINISHED} Its last note: tests failed`);
    const ended = importedView(log({ ...bare, end: 'abandoned', note: 'not needed', lines: 1 }, { ...LINES, lines: [LINES.lines[0]] }));
    expect(ended.run).toMatchObject({ state: 'abandoned', note: 'not needed', endedAt: '2026-01-05T10:01:00Z' });
    expect(importedView(log({ ...bare, end: 'failed' })).run.state).toBe('failed');
  });

  it('CONV3: a log that is not a whole imported run is refused, saying why', () => {
    const bad = (l: unknown[]): string => {
      try {
        importedView(l);
        return '';
      } catch (e) {
        expect(e).toBeInstanceOf(RunViewFault);
        return (e as Error).message;
      }
    };
    expect(bad([])).toMatch(/has no lines/);
    expect(bad([7])).toMatch(/Line 1 is not an object/);
    expect(bad([{ ...imported(), seq: 2, at: AT }])).toMatch(/Line 1 has seq 2/);
    expect(bad([{ ...imported(), seq: 1, at: 'now' }])).toMatch(/does not hold/);
    expect(bad([{ ...imported(), type: 'Nope', seq: 1, at: AT }])).toMatch(/does not hold/);
    expect(bad(log(imported()).map(() => ({ ...LINES, seq: 1, at: AT })))).toMatch(/starts with RunImported, not ImportedLines/);
    expect(bad(log(imported(), imported()))).toMatch(/RunImported comes once, first/);
    expect(bad(log(imported(), { ...LINES, from: 1 }))).toMatch(/starts at transcript line 1, not 0/);
    expect(bad(log(imported({ lines: 1 }), LINES))).toMatch(/said 1 transcript lines; more came/);
    expect(bad(log(imported({ lines: 3 }), LINES))).toMatch(/said 3 transcript lines; 2 came/);
  });
});
