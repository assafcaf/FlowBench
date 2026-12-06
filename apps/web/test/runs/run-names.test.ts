/** A run shows the names its plan gave its blocks when it was compiled (ADR-0052), never ones
 *  worked out again from today's workflow or today's naming. */
import { describe, expect, it } from 'vitest';
import type { WorkflowFile } from '@flowbench/schema';
import { runPlan } from '@flowbench/core';
import { asRun, namesOf } from '../../src/store/names';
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
    const shown = asRun(doc, { steps: rows });
    const ship = Object.fromEntries(names(shown, 'ship'));
    expect(ship['approve-spec']).toBe('Approve the spec');
    expect(ship['build']).toBe('Build (as compiled)');
    // named by neither: the block's id, never a name made up today (a run from elsewhere; see below)
    expect(ship['plan']).toBe('plan');
    // the person's file is untouched
    expect(workflowOf(doc, 'ship')?.steps.find((s) => s.id === 'approve-spec')?.name).toBeUndefined();
  });

  it('a Workflow block carries its workflow ports, so the graph draws its wires', () => {
    const shown = asRun(exampleDoc(), { steps: [] });
    const build = workflowOf(shown, 'ship')?.steps.find((s) => s.id === 'build');
    expect(build?.kind === 'workflow' ? build.inputs?.map((p) => p.name) : undefined).toEqual(['plan', 'tasks']);
  });

  it('a compiled plan names every block of every workflow it pins, copies included: no block ever shows its id', () => {
    const doc = exampleDoc();
    const planned = runPlan(doc);
    if (!planned.ok) throw new Error('the example compiles');
    const names: Record<string, string> = {};
    for (const [wf, w] of Object.entries(planned.plan.workflows)) for (const [id, p] of Object.entries(w.steps)) names[`${wf}.${id}`] = p.name;
    // the plan's names only, no step rows: the fallback to an id is never reached
    const shown = asRun(doc, { names, steps: [] });
    const today = namesOf(doc);
    for (const w of shown.workflows)
      for (const s of w.steps) {
        expect(names[`${w.id}.${s.id}`], `${w.id}.${s.id} is in the plan`).toBeDefined();
        expect(s.name).toBe(today.get(w.id)?.get(s.id));
      }
  });
});
