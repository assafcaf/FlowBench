/** The run's pace as the orchestrator reads it (ADR-0060), from a real engine log. */
import type { PlanWf } from '@flowbench/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { paceOf, stateOf } from '../src/index.js';
import { agent, errors, heldRun, planOf } from './support.js';

afterEach(() => {
  expect(errors.splice(0)).toEqual([]);
});

const sub: PlanWf = {
  id: 'sub',
  name: 'Sub',
  stages: [['start'], ['w'], ['end']],
  steps: { start: { id: 'start', key: 'sub.start', name: 'Start', kind: 'trigger' }, w: { ...agent('w'), key: 'sub.w' }, end: { id: 'end', key: 'sub.end', name: 'End', kind: 'end', result: 'success' } },
  isRoot: false,
};
const slices = planOf([{ id: 'c', key: 'main.c', name: 'Slices', kind: 'workflow', workflow: 'sub', copyIn: [], copies: { runner: 'r', me: 'c', skill: 'sub', max: 2, first: false, gather: [], items: { list: 'l.md', max: 2, first: false }, own: '.work/runs/{run}/copies/{copy}/l.md' } }], [['c']], { sub });

describe('the run\'s pace', () => {
  it('names each fan-out with its limit and how many work, each copy as a hold names it, and what is in force with its undo', async () => {
    const { run, release } = await heldRun(slices, ['- one', '- two', '- three']);
    await run.control({ change: { what: 'cap', at: 1 }, by: 'assaf', via: 'orchestrator' });
    await run.control({ change: { what: 'hold', copy: 'main:c#2', held: true }, by: 'assaf' });
    await run.control({ change: { what: 'pause', paused: true } });
    const pausedAt = run.events.at(-1)?.seq ?? 0;
    await run.control({ undo: pausedAt });
    await run.control({ change: { what: 'priority', priority: 'low' } });
    const p = paceOf(stateOf(run.events));
    expect(p).toMatchObject({ run: 'run-1', status: 'running', cap: 1, paused: false, priority: 'low' });
    expect(p.fanOuts).toEqual([{ step: 'main.c', name: 'Slices', kind: 'copies', max: 2, working: 2, waiting: 1, finished: 0 }]);
    expect(p.copies.map((c) => [c.copy, c.name, c.item, c.held])).toEqual([
      ['main/c#1', 'Slices · 1', '- one', false],
      ['main/c#2', 'Slices · 2', '- two', true],
      ['main/c#3', 'Slices · 3', '- three', false],
    ]);
    expect(p.inForce).toEqual([
      { text: 'at most 1 at once', by: 'assaf', via: 'orchestrator', undo: expect.any(Number) as unknown },
      { text: 'copy main/c#2 held', by: 'assaf', undo: expect.any(Number) as unknown },
      { text: 'priority low', undo: expect.any(Number) as unknown },
    ]);
    await run.control({ change: { what: 'hold', copy: 'main/c#2', held: false } });
    await run.control({ change: { what: 'cap', at: null } });
    release();
    await run.settled();
    expect(paceOf(stateOf(run.events)).fanOuts).toMatchObject([{ working: 0, waiting: 0, finished: 3 }]);
  });

  it('a step cap shows on its fan-out; a run with no fan-out has none to show', async () => {
    const items = planOf([agent('a', { name: 'Review', items: { list: 'l.md', max: 3, first: false } })], [['a']]);
    const { run, release } = await heldRun(items, ['- x']);
    await run.control({ change: { what: 'cap', step: 'main.a', at: 2 } });
    expect(paceOf(stateOf(run.events)).fanOuts).toMatchObject([{ step: 'main.a', name: 'Review', kind: 'items', max: 3, cap: 2, working: 1 }]);
    release();
    await run.settled();
    const plain = await heldRun(planOf([agent('b')], [['b']]), []);
    expect(paceOf(stateOf(plain.run.events))).toMatchObject({ fanOuts: [], copies: [], inForce: [] });
    plain.release();
    await plain.run.settled();
  });
});
