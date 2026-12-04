/**
 * Copies of a nested workflow on the run page (docs/runs-copies.md): the run as one copy sees it,
 * a copy's state, the block's progress counted in copies, and the transcript's tree of agents.
 * Fixture: fixtures/pad-like (ship › build).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WorkflowFile } from '@flowbench/schema';
import { describe, expect, it } from 'vitest';
import type { CopySet, Lane, RunView, StepRow } from '../../src/runs/api';
import { copyAt, copyRun, copyState, lanesOfCopy, lastPass, runnerOf, unscope } from '../../src/runs/copies';
import { blockStates, progressWord } from '../../src/runs/graph';
import { copyName, holds, kidName, kidsOf, stepKeyOf, voiceGroups, voicesOf } from '../../src/runs/activity';

const doc = JSON.parse(readFileSync(join(__dirname, '../../../../fixtures/pad-like/workflow.json'), 'utf8')) as WorkflowFile;
const R = (key: string, name: string, kind: string, status?: StepRow['status'], depth = 0): StepRow => ({ key, name, kind, depth, ...(status ? { status } : {}) });
const copySteps = (w?: StepRow['status'], i?: StepRow['status']) => [R('build.start', 'Start build', 'trigger'), R('build.write-tests', 'Write tests', 'agent', w), R('build.implement', 'Implement', 'agent', i), R('build.run-tests', 'Tests pass?', 'check'), R('build.finish', 'Build done', 'end')];
const set: CopySet = {
  key: 'ship.build',
  workflow: 'build',
  passes: [
    { n: 1, copies: [{ id: '1', label: 'T1', title: 'Board', status: 'done', steps: copySteps('done', 'done') }] },
    {
      n: 2,
      copies: [
        { id: '1', label: 'T2', title: 'Drag', status: 'done', steps: copySteps('done', 'done') },
        { id: '2', label: 'T3', title: 'Rename', status: 'start', steps: copySteps('done', 'start') },
      ],
    },
  ],
};
const lane = (id: string, key: string, who: string, copy?: string, parent?: string, state: Lane['state'] = 'running'): Lane => ({ id, key, kind: 'agent', who, state, ...(copy ? { copy } : {}), ...(parent ? { parent } : {}) });
const lanes = [lane('a-o', 'ship.plan', 'planner', undefined, undefined, 'done'), lane('a-r2', 'build.2', 'workflow-runner', '2'), lane('a-w2', 'build.2.write-tests', 'test-writer', '2', 'a-r2', 'done'), lane('a-i2', 'build.2.implement', 'implementer', '2', 'a-r2'), lane('a-x', 'build.2-1.implement', 'implementer', '2-1', 'a-i2')];
const run = { state: 'running', steps: [R('ship.build', 'Build', 'workflow', 'start'), R('build.write-tests', 'Write tests', 'agent', undefined, 1), R('build.implement', 'Implement', 'agent', undefined, 1)], lanes, items: [], copies: [set], files: [] } as unknown as RunView;

describe('a copy as it sees the run', () => {
  it('takes its id out of a key, leaving other copies alone', () => {
    expect(unscope('build.2.implement', '2')).toBe('build.implement');
    expect(unscope('build.2-1.implement', '2')).toBe('build.1.implement');
    expect(unscope('build.3.implement', '2')).toBeUndefined();
    expect(unscope('build.implement', '2')).toBeUndefined();
  });
  it('has its own rows, agents and copies', () => {
    const c = set.passes[1]!.copies[1]!;
    const v = copyRun(run, set, c);
    expect(v.steps.find((r) => r.key === 'build.implement')?.status).toBe('start');
    // its runner is the copy itself, not an agent inside it
    expect(v.lanes!.map((l) => [l.key, l.copy])).toEqual([
      ['build.write-tests', undefined],
      ['build.implement', undefined],
      ['build.1.implement', '1'],
    ]);
    expect(lanesOfCopy(lanes, '1')).toEqual([]);
    expect(runnerOf(lanes, set, '2')?.id).toBe('a-r2');
  });
  it('says where a copy is and how it stands', () => {
    const c = set.passes[1]!.copies[1]!;
    expect(copyAt(c)?.name).toBe('Implement');
    expect(copyState(c, run)).toBe('running');
    expect(copyState(c, { ...run, state: 'stopped' })).toBe('stopped');
    expect(copyState(c, { ...run, items: [{ id: 'x', rid: 'r', kind: 'halt', key: 'build.2.implement', question: '?', answers: [], show: [], since: '' }] } as unknown as RunView)).toBe('needs-you');
    // a run given up waits on nobody: a copy it left halted or under way was abandoned there
    const halted = { ...c, steps: c.steps.map((r, i) => (i === 0 ? { ...r, status: 'blocked' as const, waiting: true as const } : r)) };
    expect(copyState(halted, { ...run, state: 'abandoned' })).toBe('abandoned');
    expect(copyState(halted, { ...run, state: 'failed' })).not.toBe('needs-you');
  });
  it('a set that has no pass yet (it just started) shows an empty one', () => {
    expect(lastPass({ ...set, passes: [] })).toEqual({ n: 1, copies: [] });
    expect(lastPass(set)).toBe(set.passes.at(-1));
  });
  it('counts the block in copies of its latest pass', () => {
    const b = blockStates(doc, 'ship', run).get('build')!;
    expect(b.progress).toEqual({ done: 1, total: 2, of: 'copies' });
    expect(progressWord(b.progress!)).toBe('1 of 2 done');
  });
});

describe('the transcript as a tree', () => {
  const lines = [{ lane: 'a-o' }, { lane: 'a-i2' }, { lane: 'a-x' }];
  const voices = voicesOf(lines, lanes);
  it('keeps an agent that started agents, so they have a place', () => {
    expect(voices.map((v) => v.id)).toEqual(['', 'a-o', 'a-r2', 'a-i2', 'a-x']);
    expect(kidsOf(voices, 'a-r2').map((v) => v.id)).toEqual(['a-i2']);
    expect(holds(voices, 'a-r2', 'a-x')).toBe(true);
  });
  it('lists a copy under the block that started it, named by its item', () => {
    const steps = [{ key: 'ship.plan', name: 'Plan' }, { key: 'ship.build', name: 'Build' }, { key: 'build.implement', name: 'Implement' }];
    const groups = voiceGroups(voices, steps, [set]);
    expect(groups.map((g) => [g.name, g.voices.map((v) => v.id), g.who])).toEqual([
      ['Plan', ['a-o'], 'planner'],
      ['Build', ['a-r2'], undefined],
    ]);
    expect(copyName(lanes[1]!, [set])).toBe('T3 Rename');
    expect(kidName(lanes[3]!, steps, lanes[1])).toBe('Implement');
    expect(stepKeyOf('build.2.implement.3')).toBe('build.implement');
  });
});

describe('where a request inside a copy is answered', () => {
  it('a halt of a copy step (no agent) opens that copy, at that step; a run-level one stays at the top', async () => {
    const { placeOf } = await import('../../src/runs/workspaceModel');
    const { workflowOf } = await import('../../src/runs/graph');
    const ship = workflowOf(doc, 'ship')!;
    const halt = { id: 'h1', kind: 'halt', key: 'build.2.implement', step: 'Implement', question: 'build-2 conflicts with the run branch', answers: [{ id: 'retry', label: 'Retry' }], show: [] };
    const gate = { id: 'g1', kind: 'gate', key: 'ship.approve-spec', step: 'Approve spec', question: 'Build this?', answers: [], show: [] };
    const v = { ...run, items: [halt, gate] } as unknown as RunView;
    expect(placeOf(doc, ship, v, 'h1')).toEqual({ path: [{ block: 'build', copy: '2' }], step: 'implement' });
    expect(placeOf(doc, ship, v, 'g1')).toEqual({ path: [], step: 'approve-spec' });
    expect(placeOf(doc, ship, v, 'nope')).toBeUndefined();
  });
});
