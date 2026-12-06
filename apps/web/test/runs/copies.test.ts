/**
 * Copies of a nested workflow on the run page (docs/runs-copies.md): the run as one copy sees it,
 * a copy's state, the block's progress counted in copies, and the transcript's tree of agents.
 * Fixture: fixtures/pad-like (ship › build).
 */
import { asShown } from '../../src/store/names';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WorkflowFile } from '@flowbench/schema';
import { describe, expect, it } from 'vitest';
import type { CopyRow, CopySet, Lane, RunView, StepRow } from '../../src/runs/api';
import { copyAt, copyRun, copyState, itemsDone, lanesOfCopy, lastPass, peakOf, roundWord, runnerOf, timelineOf, unscope } from '../../src/runs/copies';
import { badgeOf, blockStates, progressWord } from '../../src/runs/graph';
import { copyName, holds, kidName, kidsOf, stepKeyOf, voiceGroups, voicesOf } from '../../src/runs/activity';

// as the run page draws it: named and with nested ports (ADR-0052)
const doc = asShown(JSON.parse(readFileSync(join(__dirname, '../../../../fixtures/pad-like/workflow.json'), 'utf8')) as WorkflowFile);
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
    expect(runnerOf(lanes, set, set.passes[1]!.copies[1]!)?.id).toBe('a-r2');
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
  it('counts the block in items over every round, each by its latest copy, and names the round', () => {
    const b = blockStates(doc, 'ship', run).get('build')!;
    expect(b.progress).toEqual({ done: 2, total: 3, of: 'copies', round: 2 });
    expect(progressWord(b.progress!)).toBe('2 of 3 done');
    expect(badgeOf(b)).toBe('2 of 3 done · round 2');
  });
});

describe('rounds and the copies on one clock', () => {
  const at = (m: number, s = 0) => new Date(Date.UTC(2026, 11, 4, 11, m, s)).toISOString();
  const S = (key: string, name: string, status: StepRow['status'], from: number, to?: number): StepRow => ({ key, name, kind: 'agent', depth: 0, status, startedAt: at(from), ...(to !== undefined ? { endedAt: at(to) } : {}) });
  const copy = (id: string, label: string, from: number, tests: number, impl: number, end?: number, merged?: [number, number]): CopyRow => ({
    id,
    label,
    item: `- ${label}: task`,
    status: end !== undefined ? 'done' : 'start',
    startedAt: at(from),
    ...(end !== undefined ? { endedAt: at(end) } : {}),
    steps: [S('build.write-tests', 'Write tests', 'done', tests, impl), S('build.implement', 'Implement', end !== undefined ? 'done' : 'start', impl, end)],
    ...(merged ? { merges: [{ from: at(merged[0]), at: at(merged[1]), ok: true }] } : {}),
  });
  // five tasks, three at a time: T4 and T5 wait for a place; T1–T3 merge one after the other;
  // a loop runs the block again for T4 and T5 on the new base
  const r1 = [copy('1', 'T1', 22, 22, 24, 28, [28, 29]), copy('2', 'T2', 22, 22, 25, 29, [28, 30]), copy('3', 'T3', 22, 22, 25, 30, [30, 31]), copy('4', 'T4', 22, 28, 29, 32), copy('5', 'T5', 22, 29, 30, 33)];
  const r2 = [copy('1', 'T4', 34, 34, 35), copy('2', 'T5', 34, 34, 35)];
  const two: CopySet = { key: 'ship.build', workflow: 'build', passes: [{ n: 1, copies: r1 }, { n: 2, copies: r2 }] };
  const live = { state: 'running', items: [] } as unknown as RunView;
  it('names a later round by the items it does again', () => {
    expect(roundWord(two, two.passes[0]!)).toBe('Round 1 · 5 copies');
    expect(roundWord(two, two.passes[1]!)).toBe('Round 2 · redo T4, T5');
    expect(roundWord({ ...two, passes: [two.passes[0]!] }, two.passes[0]!)).toBe('');
    expect(itemsDone(two)).toEqual({ done: 3, total: 5 });
  });
  it('puts every copy on one clock: lanes, the wait for a place, the peak at once, the merges one at a time', () => {
    const now = Date.parse(at(36));
    const t = timelineOf(two, live, now);
    expect(t.from).toBe(Date.parse(at(22)));
    expect(t.to).toBe(now);
    expect(t.rounds.map((r) => [r.word, r.tracks.length, r.peak])).toEqual([
      ['Round 1 · 5 copies', 5, 3],
      ['Round 2 · redo T4, T5', 2, 2],
    ]);
    // T4 waited for a place from 11:22 to 11:28: hatched, and not work
    expect(t.rounds[0]!.tracks[3]!.spans[0]).toMatchObject({ tone: 'wait', from: Date.parse(at(22)), to: Date.parse(at(28)) });
    // only the latest round can be followed; its copies at work run to now
    expect(t.rounds.map((r) => r.tracks.every((k) => k.live))).toEqual([false, true]);
    expect(t.rounds[1]!.tracks[0]!.spans.at(-1)).toMatchObject({ tone: 'running', to: now });
    expect(t.merges.map((m) => m.label)).toEqual(['T1', 'T2', 'T3']);
    // T4 + T5's round 2 overlaps T1–T3's work? no: three at most at any moment
    expect(t.peak).toBe(3);
  });
  it('shows a copy only the agents of its own round (a later round reuses copy ids)', () => {
    const old = { ...lane('a-old', 'build.1.write-tests', 'test-designer', '1', undefined, 'done'), startedAt: at(22) };
    const mine = { ...lane('a-new', 'build.1.write-tests', 'test-designer', '1'), startedAt: at(34, 5) };
    const v = copyRun({ ...run, lanes: [old, mine] } as RunView, two, two.passes[1]!.copies[0]!);
    expect(v.lanes!.map((l) => l.id)).toEqual(['a-new']);
    // and an earlier round's copy keeps its own, not the later round's
    expect(copyRun({ ...run, lanes: [old, mine] } as RunView, two, two.passes[0]!.copies[0]!).lanes!.map((l) => l.id)).toEqual(['a-old']);
  });
  it('counts back to back as one after the other, not at once', () => {
    expect(peakOf([{ from: 0, to: 5 }, { from: 5, to: 9 }])).toBe(1);
    expect(peakOf([{ from: 0, to: 5 }, { from: 4, to: 9 }, { from: 4, to: 6 }])).toBe(3);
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

describe('a request names its step by ids (ADR-0051 item 4, authoring #24)', () => {
  it('opens the copy and the step its ids name, inside a copy too, never a position in its key', async () => {
    const { placeOf, stepOfItem } = await import('../../src/runs/workspaceModel');
    const { workflowOf } = await import('../../src/runs/graph');
    const { atIn } = await import('../../src/runs/copies');
    const ship = workflowOf(doc, 'ship')!;
    const build = workflowOf(doc, 'build')!;
    const halt = { id: 'h2', kind: 'halt', key: 'build.2.implement', at: { workflow: 'build', step: 'implement', copy: '2', attempt: 1 }, step: 'Implement', question: 'Tests failed', answers: [{ id: 'retry', label: 'Retry' }], show: [] };
    const gate = { id: 'g2', kind: 'gate', key: 'ship.approve-spec', at: { workflow: 'ship', step: 'approve-spec' }, step: 'Approve spec', question: 'Build this?', answers: [], show: [] };
    const v = { ...run, items: [halt, gate] } as unknown as RunView;
    expect(placeOf(doc, ship, v, 'h2')).toEqual({ path: [{ block: 'build', copy: '2' }], step: 'implement' });
    expect(placeOf(doc, ship, v, 'g2')).toEqual({ path: [], step: 'approve-spec' });
    // at the top, a copy's request is no step of this level; in its copy, it is its step
    expect(stepOfItem({ wf: ship }, halt)).toBeUndefined();
    expect(stepOfItem({ wf: build }, { ...halt, at: atIn(halt.at, '2')! })).toBe('implement');
    expect(stepOfItem({ wf: build }, { at: { workflow: 'build', step: 'nope' } })).toBeUndefined();
    expect(stepOfItem({ wf: ship }, { key: 'ship.approve-spec.2' })).toBe('approve-spec');
    expect(stepOfItem({ wf: ship }, {})).toBeUndefined();
    expect(atIn({ workflow: 'build', step: 'x', copy: '2-1' }, '2')).toEqual({ workflow: 'build', step: 'x', copy: '1' });
    expect(atIn({ workflow: 'build', step: 'x', copy: '3' }, '2')).toBeUndefined();
  });
});

describe('every needs-you row opens where it is answered (QA P5-5, ADR-0051 item 4)', () => {
  it('lands each open request on a step the page can select: its level, its copy, its step, never a nested workflow block', async () => {
    const { placeOf, scopeAt } = await import('../../src/runs/workspaceModel');
    const { workflowOf } = await import('../../src/runs/graph');
    const ship = workflowOf(doc, 'ship')!;
    const base = { answers: [{ id: 'retry', label: 'Retry' }], show: [], since: '2026-12-06T11:30:00Z' };
    const items = [
      { ...base, id: 'halt1', kind: 'halt', halt: 'step', at: { workflow: 'build', step: 'implement', copy: '2', attempt: 2 }, step: 'Implement', question: 'Tests failed' },
      { ...base, id: 'halt2', kind: 'halt', halt: 'step', at: { workflow: 'ship', step: 'build' }, step: 'Build', question: 'Build ended unsuccessfully' },
      { ...base, id: 'g1', kind: 'gate', at: { workflow: 'ship', step: 'approve-spec' }, step: 'Approve spec', question: 'Build this?' },
      { ...base, id: 'q1', kind: 'question', lane: 'a-i2', at: { workflow: 'build', step: 'implement', copy: '2' }, step: 'Implement', question: 'Which file?' },
    ];
    const v = { ...run, items } as unknown as RunView;
    for (const i of items) {
      const to = placeOf(doc, ship, v, i.id);
      expect(to, i.id).toBeDefined();
      const s = scopeAt(doc, ship, v, to!.path);
      // the Workspace keeps a selection only when it names a step of its level that is not a nested workflow
      expect(s.wf.steps.find((x) => x.id === to!.step)?.kind, i.id).not.toBe('workflow');
      expect(s.wf.steps.some((x) => x.id === to!.step), i.id).toBe(true);
    }
    expect(placeOf(doc, ship, v, 'halt1')).toEqual({ path: [{ block: 'build', copy: '2' }], step: 'implement' });
    expect(placeOf(doc, ship, v, 'q1')).toEqual({ path: [{ block: 'build', copy: '2' }], step: 'implement', lane: 'a-i2' });
    expect(placeOf(doc, ship, v, 'halt2')?.path[0]?.block).toBe('build');
  });
});
