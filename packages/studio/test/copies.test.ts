import { describe, expect, it } from 'vitest';
import type { Manifest } from '@flowbench/schema';
import { copiesOf, copyKey, labelOf, listItems, listOf, scopeLog, stateFromLog, wfTree } from '../src/runs/copies.js';
import { foldCall, jobOf, runnerOf } from '../src/runs/activity.js';
import { stepRows } from '../src/runs/derive.js';
import type { Lane } from '../src/runs/types.js';

const step = (id: string, kind: string, name: string, stage: number, extra: object = {}) => ({ id, kind, name, stage, inputs: [], outputs: [], reportLine: '', depth: 0, ...extra });

/** A parent that splits work into a list and builds each item with a nested workflow, in passes (a loop). */
const M = {
  workflows: [
    {
      id: 'main',
      name: 'Main',
      skill: 'main-run',
      stages: [['start'], ['split'], ['build'], ['more'], ['done']],
      steps: [
        step('start', 'trigger', 'Start', 0),
        step('split', 'agent', 'Split', 1, { outputs: [{ port: 'items', artifact: 'todo', path: '.work/runs/{run}/todo.md' }] }),
        step('build', 'workflow', 'Build each', 2, { workflow: 'one' }),
        step('more', 'check', 'All built?', 3),
        step('done', 'end', 'Done', 4),
      ],
      connections: [{ id: 'c2', kind: 'dispatch', from: { step: 'split', port: 'items' }, to: { step: 'build', port: 'items' }, forEach: 'items', artifact: 'todo' }],
      loops: [{ connection: 'c9', from: 'more', to: 'split', maxAttempts: 5, counter: 'loops/main.c9.count', onExhausted: 'halt' }],
      gates: [],
    },
    {
      id: 'one',
      name: 'One',
      skill: 'one-run',
      stages: [['start'], ['write'], ['test'], ['inner'], ['done']],
      steps: [
        step('start', 'trigger', 'Start', 0),
        step('write', 'agent', 'Write it', 1, { outputs: [{ port: 'brief', path: '.work/runs/{run}/copies/{copy}/brief.md' }] }),
        step('test', 'check', 'Tests pass?', 2),
        step('inner', 'workflow', 'Polish', 3, { workflow: 'polish' }),
        step('done', 'end', 'Done', 4),
      ],
      connections: [],
      loops: [{ connection: 'c4', from: 'test', to: 'write', maxAttempts: 3, counter: 'loops/one.c4.count', onExhausted: 'halt' }],
      gates: [],
    },
    { id: 'polish', name: 'Polish', skill: 'polish-run', stages: [['start'], ['tidy'], ['end']], steps: [step('start', 'trigger', 'Start', 0), step('tidy', 'agent', 'Tidy', 1), step('end', 'end', 'End', 2)], connections: [], loops: [], gates: [] },
  ],
  artifacts: [{ name: 'todo', format: 'md', path: '.work/runs/{run}/todo.md', items: '^- [A-Z]+[0-9]+:' }],
} as unknown as Manifest;

const ev = (min: number, text: string) => ({ at: `2026-11-30T10:${String(min).padStart(2, '0')}:00Z`, text });

describe('copy keys', () => {
  const wfs = wfTree(M, 'one');
  it('knows the nested workflow and what it runs', () => {
    expect([...wfs]).toEqual(['one', 'polish']);
  });
  it('reads a copy key, never a plain or item key', () => {
    expect(copyKey('one.3.write', wfs)).toEqual({ wf: 'one', copy: '3', rest: 'write' });
    expect(copyKey('polish.2-1.tidy', wfs)).toEqual({ wf: 'polish', copy: '2-1', rest: 'tidy' });
    expect(copyKey('one.write', wfs)).toBeUndefined();
    expect(copyKey('one.write.2', wfs)).toBeUndefined();
    expect(copyKey('main.3.write', wfs)).toBeUndefined();
  });
  it('takes the copy id out of its own events and leaves the rest out', () => {
    const log = { events: [ev(1, 'STEP one.2.write start'), ev(2, 'STEP one.3.write start'), ev(3, 'VERDICT FAIL one.2.test exit=1'), ev(4, 'ATTEMPT one.2.c4 1/3 (re-runs: one.2.write one.2.test)'), ev(5, 'STEP main.build.2 done'), ev(6, 'STEP one.2-1.write start')] };
    expect(scopeLog(log, '2', wfs).events.map((e) => e.text)).toEqual(['STEP one.write start', 'VERDICT FAIL one.test exit=1', 'ATTEMPT one.c4 1/3 (re-runs: one.write one.test)', 'STEP one.1.write start']);
  });
});

describe('state from the log', () => {
  it('follows steps, checks, gates and loops as fb.sh state would', () => {
    const s = stateFromLog({ events: [ev(1, 'STEP one.write start'), ev(2, 'STEP one.write done: wrote it'), ev(3, 'CHECK one.test started: tests'), ev(4, 'VERDICT FAIL one.test exit=1'), ev(5, 'ATTEMPT one.c4 2/3 (re-runs: one.write one.test)'), ev(6, 'STEP one.write start')] });
    expect(s.steps).toEqual({ 'one.write': 'start' });
    expect(s.retries).toEqual([{ loop: 'one.c4', k: 2, max: 3 }]);
    expect(s.targets).toEqual({ 'one.c4': 'one.write' });
  });
});

describe('labels', () => {
  it('takes an id from the item line when it has one', () => {
    expect(labelOf('- T3: Lists can be renamed', '1')).toEqual({ label: 'T3', title: 'Lists can be renamed' });
    expect(labelOf('- #12 – Fix the login', '1')).toEqual({ label: '#12', title: 'Fix the login' });
    expect(labelOf('* data/2026-11.csv', '4')).toEqual({ label: '4', title: 'data/2026-11.csv' });
    expect(labelOf(undefined, '2')).toEqual({ label: '2' });
  });
  it('reads the list the dispatch goes over', () => {
    expect(listOf(M, 'main.build')).toEqual({ path: '.work/runs/{run}/todo.md', re: '^- [A-Z]+[0-9]+:' });
    expect(listItems('# Todo\n- A1: one\nnote\n- B2: two\n', '^- [A-Z]+[0-9]+:')).toEqual(['- A1: one', '- B2: two']);
    expect(listItems('1. first\n- second\ntext')).toEqual(['1. first', '- second']);
  });
});

describe('copies of a dispatched block', () => {
  const log = {
    events: [
      ev(0, 'STEP main.build start'),
      ev(1, 'STEP main.build.1 start: - A1: First thing'),
      ev(1, 'STEP main.build.2 start: - B2: Second thing'),
      ev(2, 'STEP one.1.write start'),
      ev(2, 'STEP one.2.write start'),
      ev(3, 'STEP one.1.write done'),
      ev(3, 'CHECK one.1.test started: tests'),
      ev(4, 'VERDICT PASS one.1.test'),
      ev(4, 'STEP one.1.inner start'),
      ev(5, 'STEP polish.1.tidy start'),
      ev(6, 'STEP polish.1.tidy done'),
      ev(6, 'STEP one.1.inner done'),
      ev(6, 'STEP one.1.done done'),
      ev(7, 'STEP main.build.1 done'),
      ev(7, 'STEP one.2.write done'),
      ev(8, 'VERDICT FAIL one.2.test exit=1'),
      ev(8, 'ATTEMPT one.2.c4 1/3 (re-runs: one.2.write one.2.test)'),
      ev(9, 'STEP one.2.write start'),
      // a second pass of the block (the loop ran it again), with copies the old kit left unnamed
      ev(20, 'ATTEMPT main.c9 1/5 (re-runs: main.split main.build one main.more)'),
      ev(21, 'STEP main.build start'),
      ev(22, 'STEP one.1.write start'),
    ],
  };
  const sets = copiesOf(M, 'main', log, { runId: 'r1', items: () => ['- C3: Third thing'] });
  it('finds one set per block, a pass per start', () => {
    expect(sets.map((s) => [s.key, s.workflow, s.passes.length])).toEqual([['main.build', 'one', 2]]);
  });
  it('names each copy by its item and gives it its own steps', () => {
    const [p1, p2] = sets[0]!.passes;
    expect(p1!.copies.map((c) => [c.id, c.label, c.title, c.status])).toEqual([
      ['1', 'A1', 'First thing', 'done'],
      ['2', 'B2', 'Second thing', 'start'],
    ]);
    const one = p1!.copies[0]!;
    const st = (key: string) => one.steps.find((r) => r.key === key)?.status;
    expect([st('one.write'), st('one.test'), st('one.inner'), st('polish.tidy'), st('one.done')]).toEqual(['done', 'done', 'done', 'done', 'done']);
    const two = p1!.copies[1]!;
    expect(two.steps.find((r) => r.key === 'one.write')).toMatchObject({ status: 'start', tries: { k: 1, max: 3 } });
    expect(two.steps.find((r) => r.key === 'one.test')?.status).toBeUndefined();
    // the last pass: the item comes from the list on disk when its start line named none
    expect(p2!.copies.map((c) => [c.id, c.label, c.title, c.status])).toEqual([['1', 'C3', 'Third thing', 'start']]);
  });
  it('shows the files each copy wrote in its own folder', () => {
    const [p1] = sets[0]!.passes;
    expect(p1!.copies.map((c) => c.steps.find((r) => r.key === 'one.write')?.outputs)).toEqual([['.work/runs/r1/copies/1/brief.md'], ['.work/runs/r1/copies/2/brief.md']]);
    // the run's own rows name no copy's file
    const rows = stepRows(M, 'main', stateFromLog(log), log, {}, 'r1');
    expect(rows.find((r) => r.key === 'one.write')).toBeDefined();
    expect(rows.flatMap((r) => r.outputs ?? []).some((p) => p.includes('copies/'))).toBe(false);
  });
});

describe('agents of a copy', () => {
  it('reads the copy from a prompt', () => {
    expect(jobOf('Run r. Copy 3. Job: .flowbench/jobs/one/write.md')).toEqual({ key: 'one.3.write', copy: '3' });
    expect(runnerOf('Run r. Skill: one-run. Copy 3. Item 3: - A1: First')).toEqual({ skill: 'one-run', copy: '3', item: '- A1: First' });
  });
  it('puts a copy\'s agents under its runner, keyed by the copy', () => {
    const lanes: Lane[] = [];
    const wfOfSkill = (s: string) => (s === 'one-run' ? 'one' : undefined);
    foldCall(lanes, { id: 'r3', title: 'build', status: 'running', agent: { type: 'workflow-runner', prompt: 'Run r. Skill: one-run. Copy 3. Item 3: - A1: First' } }, 't1', { wfOfSkill });
    // the runner forgot the copy in its agent's prompt: the agent still works in copy 3
    foldCall(lanes, { id: 'w3', parent: 'r3', title: 'write', status: 'running', agent: { type: 'builder', prompt: 'Run r. Job: .flowbench/jobs/one/write.md' } }, 't2', { wfOfSkill });
    // an agent with a prompt of its own, started by a followed agent, sits under it
    foldCall(lanes, { id: 'x3', parent: 'w3', title: 'look', status: 'running', agent: { type: 'Explore', description: 'Find the tests', prompt: 'find tests' } }, 't3', { wfOfSkill });
    expect(lanes.map((l) => [l.id, l.key, l.who, l.copy, l.parent, l.title])).toEqual([
      ['a-r3', 'one.3', 'workflow-runner', '3', undefined, '- A1: First'],
      ['a-w3', 'one.3.write', 'builder', '3', 'a-r3', undefined],
      ['a-x3', 'one.3.write', 'Explore', '3', 'a-w3', 'Find the tests'],
    ]);
  });
  it('keeps the agents of two copies apart', () => {
    const lanes: Lane[] = [];
    for (const c of ['1', '2']) foldCall(lanes, { id: `w${c}`, title: 'write', status: 'completed', output: 'REPORT write DONE', agent: { type: 'builder', prompt: `Run r. Copy ${c}. Job: .flowbench/jobs/one/write.md` } }, 't1');
    expect(lanes.map((l) => l.key)).toEqual(['one.1.write', 'one.2.write']);
  });
});
