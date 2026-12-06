/**
 * The run as a short plan (docs/runs-progress.md): phases cut at gates and sub-workflows, checks as
 * marks on the step they judge, a fired loop in words, which phases open by themselves.
 * Fixture: fixtures/pad-like (ship › build; build's Tests pass? judges Implement and loops back to it).
 */
import { asShown } from '../../src/store/names';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WorkflowFile } from '@flowbench/schema';
import { describe, expect, it } from 'vitest';
import { blockStates, workflowOf } from '../../src/runs/graph';
import { judgedBy, openPhases, phaseOfBlock, phasesOf, phaseShare, phaseState, retryWord } from '../../src/runs/progress';
import type { StepRow } from '../../src/runs/api';

// as the run page draws it: named and with nested ports (ADR-0052)
const doc = asShown(JSON.parse(readFileSync(join(__dirname, '../../../../fixtures/pad-like/workflow.json'), 'utf8')) as WorkflowFile);
const ship = workflowOf(doc, 'ship')!;
const build = workflowOf(doc, 'build')!;
const row = (key: string, status?: StepRow['status'], o: Partial<StepRow> = {}): StepRow => ({ key, name: key, kind: 'agent', depth: key.split('.').length - 2, ...(status ? { status } : {}), ...o });
const plan = (steps: StepRow[], wf = ship) => {
  const run = { steps, items: [] };
  const states = blockStates(doc, wf.id, run);
  return { states, phases: phasesOf(wf, states, run) };
};

describe('phases', () => {
  it('cut after each gate, a sub-workflow on its own; no trigger, end or check rows', () => {
    const { phases } = plan([]);
    expect(phases.map((p) => [p.name, p.steps.map((s) => s.step.name)])).toEqual([
      ['Write spec', ['Write spec', 'Approve spec']],
      ['Plan', ['Plan']],
      ['Build', ['Build']],
      ['Summarize change', ['Summarize change', 'Approve change']],
    ]);
    expect(phases[2]!.workflow).toBe('build');
  });
  it('a check is a mark on the step whose work reaches it', () => {
    expect([...judgedBy(build)]).toEqual([['run-tests', 'implement']]);
    const { phases } = plan([], build);
    expect(phases.flatMap((p) => p.steps).map((s) => [s.step.id, s.checks.map((c) => c.id)])).toEqual([
      ['write-tests', []],
      ['implement', ['run-tests']],
    ]);
    expect(phaseOfBlock(phases, 'run-tests')?.steps.some((s) => s.step.id === 'implement')).toBe(true);
  });
  it('a phase wears the state that matters most; the ones at work open, else the last one done', () => {
    const { states, phases } = plan([row('ship.start', 'done'), row('ship.spec', 'done'), row('ship.approve-spec', 'start', { waiting: true })]);
    expect(phases.map((p) => phaseState(p, states))).toEqual(['needs-you', 'idle', 'idle', 'idle']);
    expect([...openPhases(phases, states)]).toEqual(['ship.spec']);
    expect(phaseShare(phases[0]!, states)).toBe(0.75);
    const done = plan([row('ship.spec', 'done'), row('ship.approve-spec', 'done'), row('ship.plan', 'done')]);
    expect(phaseState(done.phases[1]!, done.states)).toBe('done');
    expect([...openPhases(done.phases, done.states)]).toEqual(['ship.plan']);
  });
});

describe('a loop that fired', () => {
  it('says which try and who sent it back; once done, how many it took; nothing when no loop fired', () => {
    const tries = { k: 2, max: 3, loop: 'build.n7' };
    expect(retryWord(build, [row('build.implement', 'start', { tries })], 'running')).toBe('try 2 of 3 · sent back by Tests pass?');
    expect(retryWord(build, [row('build.implement', 'done', { tries })], 'done')).toBe('took 2 tries · sent back by Tests pass?');
    expect(retryWord(build, [row('build.implement', 'done')], 'done')).toBeUndefined();
  });
});
