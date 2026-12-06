/**
 * Runnability is per entry (QA P13-1, ADR-0048 amendment, F34): a run starts at one started
 * workflow. An empty started workflow beside one with steps blocks only itself: the version
 * compiles, and the plan's entries leave it out. With no started workflow that has steps, the
 * version is not runnable (F31).
 */
import { describe, expect, it } from 'vitest';
import { addWorkflow, runPlan, validate } from '../../src/index.js';
import { load } from '../validate/helpers.js';

/** The QA case: a project whose main workflow is an empty Start → Done, beside a started workflow with steps. */
function emptyRoot() {
  const d = load('invalid/warnings/f34-started-workflow-with-no-step.json');
  d.root = 'hotfix'; // the main workflow is the empty one, as on the PC
  return d;
}

describe('a version whose main workflow is empty, beside a started workflow with steps', () => {
  it('compiles; its plan starts only the workflow that has steps', () => {
    const d = emptyRoot();
    const r = runPlan(d);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.entries.map((e) => e.workflow)).toEqual(['ship']);
    expect(validate(d).filter((x) => x.level === 'error')).toEqual([]);
    expect(validate(d).map((x) => [x.rule, x.at.workflow])).toEqual([['F34', 'hotfix']]);
  });

  it('is not runnable once no started workflow has steps (F31)', () => {
    const d = emptyRoot();
    d.workflows = d.workflows.filter((w) => w.id === 'hotfix');
    const r = runPlan(d);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.diagnostics.filter((x) => x.level === 'error').map((x) => x.rule)).toEqual(['F31']);
  });

  it('an empty workflow that is not started is still an error (F31), even beside one with steps', () => {
    const d = emptyRoot();
    addWorkflow(d, { name: 'Empty sub', id: 'empty-sub' });
    const errors = validate(d).filter((x) => x.level === 'error' && x.at.workflow === 'empty-sub');
    expect(errors.map((x) => x.rule)).toEqual(['F31']);
  });
});
