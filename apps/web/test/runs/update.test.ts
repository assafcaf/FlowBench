/** Continue a run on a newer version (docs/runs-update.md): when the run page offers it, and which rows the dialog lists. */
import { describe, expect, it } from 'vitest';
import type { WorkflowFile } from '@flowbench/schema';
import { carryLines, updateOffer } from '../../src/runs/updateModel';
import type { CarryRow } from '../../src/runs/api';

const doc = (ids: string[]) => ({ workflows: ids.map((id) => ({ id, name: id, steps: [], connections: [] })) }) as unknown as WorkflowFile;
const run = { project: 'p1', version: 5, workflowId: 'ship', state: 'stopped' as const };

describe('updateOffer', () => {
  it('offers the newest saved version of the run\'s own project and workflow, for any run, ended or not (ADR-0059)', () => {
    const v6 = { n: 6, doc: doc(['ship']) };
    expect(updateOffer(run, v6, 'p1')).toBe(v6);
    expect(updateOffer({ ...run, state: 'needs-you' }, v6, 'p1')).toBe(v6);
    expect(updateOffer({ ...run, state: 'running' }, v6, 'p1')).toBe(v6); // the dialog says to stop it first
    for (const state of ['done', 'failed', 'cancelled', 'abandoned'] as const) expect(updateOffer({ ...run, state }, v6, 'p1')).toBe(v6);
  });
  it('offers nothing when there is nothing newer, the run is continued already, or it is another project or workflow', () => {
    expect(updateOffer(run, { n: 5, doc: doc(['ship']) }, 'p1')).toBeUndefined();
    expect(updateOffer(run, undefined, 'p1')).toBeUndefined();
    expect(updateOffer({ ...run, continuedAs: 'x' }, { n: 6, doc: doc(['ship']) }, 'p1')).toBeUndefined();
    expect(updateOffer(run, { n: 6, doc: doc(['ship']) }, 'p2')).toBeUndefined();
    expect(updateOffer(run, { n: 6, doc: doc(['other']) }, 'p1')).toBeUndefined();
    const { version: _v, ...old } = run;
    expect(updateOffer(old, { n: 6, doc: doc(['ship']) }, 'p1')).toBeUndefined();
  });
});

describe('carryLines', () => {
  it('lists what changes for the run; steps still to do that nothing touched fold into a count', () => {
    const rows: CarryRow[] = [
      { key: 'ship.spec', name: 'Spec', depth: 0, fate: 'keep', was: 'done' },
      { key: 'ship.build', name: 'Build', depth: 0, fate: 'again', was: 'done', why: 'its instructions', own: true },
      { key: 'ship.par', name: 'Fan out', depth: 0, fate: 'new' },
      { key: 'ship.cur', name: 'Current', depth: 0, fate: 'todo', was: 'start', why: 'its agent', own: true },
      { key: 'ship.next', name: 'Next', depth: 0, fate: 'todo' },
      { key: 'ship.re', name: 'Chosen', depth: 0, fate: 'again', was: 'done', why: 'you chose to run it again', own: true, rerun: true },
      { key: 'ship.end', name: 'Done', depth: 0, fate: 'todo' },
    ];
    const l = carryLines(rows);
    expect(l.shown.map((r) => r.key)).toEqual(['ship.spec', 'ship.build', 'ship.par', 'ship.cur', 'ship.re']);
    expect(l.todo).toBe(2);
  });
});
