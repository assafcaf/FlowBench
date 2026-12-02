import { describe, expect, it } from 'vitest';
import type { TriggerStep } from '@flowbench/schema';
import { splitWorkflow, validate } from '../../src/index.js';
import { load } from '../validate/helpers.js';
import { must } from '../../src/fault.js';

const twoTriggers = () => load('invalid/c26-two-triggers.json');

describe('splitWorkflow', () => {
  it('moves the Trigger and the steps only it reaches into a new workflow', () => {
    const before = twoTriggers();
    expect(validate(before).map((d) => [d.rule, d.fix?.action])).toEqual([['C26', 'split-workflow']]);
    const r = splitWorkflow(before, 'ship', 'setup');
    expect(r.workflow).toBe('setup');
    expect(r.moved).toEqual(['setup', 'prepare', 'ready']);
    expect(r.shared).toEqual([]);
    expect(r.cut).toEqual([]);
    const ship = must(r.file.workflows.find((w) => w.id === 'ship'), 'r.file.workflows.find((w) => w.id === \'ship\')');
    const setup = must(r.file.workflows.find((w) => w.id === 'setup'), 'r.file.workflows.find((w) => w.id === \'setup\')');
    expect(ship.steps.map((s) => s.id)).toEqual(['start', 'plan', 'approve', 'done']);
    expect(setup.name).toBe('Setup');
    expect(setup.steps.map((s) => s.id)).toEqual(['setup', 'prepare', 'ready']);
    expect(setup.connections.map((c) => c.id)).toEqual(['c5', 'c6']);
    const t = setup.steps[0] as TriggerStep;
    expect([t.on, t.command]).toEqual(['manual', 'setup']);
    expect(validate(r.file)).toEqual([]);
    expect(before.workflows).toHaveLength(1); // the input is untouched
  });

  it('keeps a shared step in the original, copies a shared End, and reports the cut', () => {
    const f = twoTriggers();
    const wf = must(f.workflows[0], 'f.workflows[0]');
    // Prepare now hands its plan to the shared Approve plan as well; Ready goes, Done is shared.
    wf.steps = wf.steps.filter((s) => s.id !== 'ready');
    wf.connections = wf.connections.filter((c) => c.id !== 'c6');
    wf.connections.push({ id: 'c7', kind: 'handoff', from: { step: 'prepare', port: 'plan' }, to: { step: 'done', port: 'plan' } });
    wf.connections.push({ id: 'c8', kind: 'handoff', from: { step: 'prepare', port: 'plan' }, to: { step: 'approve', port: 'plan' } });
    const r = splitWorkflow(f, 'ship', 'setup');
    expect(r.moved).toEqual(['setup', 'prepare']);
    expect(r.copiedEnds).toEqual(['done']);
    expect(r.shared).toEqual(['approve']);
    expect(r.cut.map((c) => c.id)).toEqual(['c8']);
    const setup = must(r.file.workflows.find((w) => w.id === 'setup'), 'r.file.workflows.find((w) => w.id === \'setup\')');
    expect(setup.steps.map((s) => s.id)).toEqual(['setup', 'prepare', 'done']);
    expect(setup.connections.map((c) => c.id)).toEqual(['c5', 'c7']);
    const ship = must(r.file.workflows.find((w) => w.id === 'ship'), 'r.file.workflows.find((w) => w.id === \'ship\')');
    expect(ship.steps.map((s) => s.id)).toEqual(['start', 'plan', 'approve', 'done']);
    expect(ship.connections.some((c) => c.from.step === 'prepare' || c.to.step === 'prepare')).toBe(false);
    expect(validate(r.file).filter((d) => d.rule === 'C26')).toEqual([]);
  });

  it('a step only the moved Trigger reaches moves even behind a loop', () => {
    const f = twoTriggers();
    must(f.workflows[0], 'f.workflows[0]').connections.push({ id: 'c9', kind: 'loop', from: { step: 'prepare', port: 'plan' }, to: { step: 'prepare', port: 'ticket' }, maxAttempts: 2 });
    const r = splitWorkflow(f, 'ship', 'setup');
    expect(must(r.file.workflows[1], 'r.file.workflows[1]').connections.map((c) => c.id)).toEqual(['c5', 'c6', 'c9']);
  });

  it('splits the layout too: each workflow keeps the positions and folds of its own steps', () => {
    const f = twoTriggers();
    const wf = must(f.workflows[0], 'f.workflows[0]');
    const positions = Object.fromEntries(wf.steps.map((s, i) => [s.id, { x: i * 10, y: 0 }]));
    wf.layout = { positions, collapsed: ['prepare', 'plan'] };
    const r = splitWorkflow(f, 'ship', 'setup');
    const ship = must(r.file.workflows.find((w) => w.id === 'ship'), 'ship');
    const setup = must(r.file.workflows.find((w) => w.id === 'setup'), 'setup');
    expect(Object.keys(must(setup.layout, 'the new layout').positions).sort()).toEqual(['prepare', 'ready', 'setup']);
    expect(setup.layout?.collapsed).toEqual(['prepare']);
    expect(Object.keys(must(ship.layout, 'the kept layout').positions).sort()).toEqual(['approve', 'done', 'plan', 'start']);
    expect(ship.layout?.collapsed).toEqual(['plan']);
    // with nothing folded in the moved part, the new layout has no folds
    const g = twoTriggers();
    must(g.workflows[0], 'g.workflows[0]').layout = { positions: {}, collapsed: ['plan'] };
    const s = splitWorkflow(g, 'ship', 'setup');
    expect(must(s.file.workflows.find((w) => w.id === 'setup'), 'setup').layout).toEqual({ positions: {} });
    const h = twoTriggers();
    must(h.workflows[0], 'h.workflows[0]').layout = { positions: {} };
    expect(must(splitWorkflow(h, 'ship', 'setup').file.workflows.find((w) => w.id === 'ship'), 'ship').layout).toEqual({ positions: {} });
  });

  it('names the new workflow after its Trigger\'s id when its name has no letters', () => {
    const f = twoTriggers();
    const t = must(must(f.workflows[0], 'f.workflows[0]').steps.find((s) => s.id === 'setup'), 'the setup trigger');
    t.name = '—';
    expect(splitWorkflow(f, 'ship', 'setup').workflow).toBe('setup');
  });

  it('names the new workflow uniquely and refuses what it cannot split', () => {
    const f = twoTriggers();
    f.workflows.push({ ...structuredClone(must(f.workflows[0], 'f.workflows[0]')), id: 'setup', name: 'Other' });
    expect(splitWorkflow(f, 'ship', 'setup').workflow).toBe('setup-2');
    expect(() => splitWorkflow(f, 'ship', 'plan')).toThrow('"plan" is not a Trigger');
    expect(() => splitWorkflow(f, 'nope', 'setup')).toThrow('no workflow "nope"');
    const one = load('invalid/c2-loop-without-max-attempts.json');
    expect(() => splitWorkflow(one, 'ship', 'start')).toThrow('nothing to split');
  });
});
