/** A run shows the names its plan gave its blocks when it was compiled (ADR-0052), never ones
 *  worked out again from today's workflow or today's naming. */
import { describe, expect, it } from 'vitest';
import type { WorkflowFile } from '@flowbench/schema';
import { asRun } from '../../src/store/names';
import { exampleDoc } from '../../src/store/persist';
import { workflowOf } from '../../src/runs/graph';

const names = (d: WorkflowFile, wf: string) => (workflowOf(d, wf)?.steps ?? []).map((s) => [s.id, s.name]);

describe('a run names its blocks from its plan', () => {
  it('takes each name from the run step rows, even where the workflow would name it otherwise now', () => {
    const doc = exampleDoc();
    const rows = [
      { key: 'ship.approve-spec', name: 'Approve the spec' },
      { key: 'ship.build', name: 'Build (as compiled)' },
      { key: 'ship.build.1', name: 'Build (as compiled) · T1' },
    ];
    const shown = asRun(doc, rows);
    const ship = Object.fromEntries(names(shown, 'ship'));
    expect(ship['approve-spec']).toBe('Approve the spec');
    expect(ship['build']).toBe('Build (as compiled)');
    // no plan row: the block's id, never a name made up today
    expect(ship['plan']).toBe('plan');
    // the person's file is untouched
    expect(workflowOf(doc, 'ship')?.steps.find((s) => s.id === 'approve-spec')?.name).toBeUndefined();
  });

  it('a Workflow block carries its workflow ports, so the graph draws its wires', () => {
    const shown = asRun(exampleDoc(), []);
    const build = workflowOf(shown, 'ship')?.steps.find((s) => s.id === 'build');
    expect(build?.kind === 'workflow' ? build.inputs?.map((p) => p.name) : undefined).toEqual(['plan', 'tasks']);
  });
});
