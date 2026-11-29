import { describe, expect, it } from 'vitest';
import type { TriggerStep } from '@flowbench/schema';
import { splitWorkflow, validate } from '../../src/index.js';
import { load } from '../validate/helpers.js';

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
    const ship = r.file.workflows.find((w) => w.id === 'ship')!;
    const setup = r.file.workflows.find((w) => w.id === 'setup')!;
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
    const wf = f.workflows[0]!;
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
    const setup = r.file.workflows.find((w) => w.id === 'setup')!;
    expect(setup.steps.map((s) => s.id)).toEqual(['setup', 'prepare', 'done']);
    expect(setup.connections.map((c) => c.id)).toEqual(['c5', 'c7']);
    const ship = r.file.workflows.find((w) => w.id === 'ship')!;
    expect(ship.steps.map((s) => s.id)).toEqual(['start', 'plan', 'approve', 'done']);
    expect(ship.connections.some((c) => c.from.step === 'prepare' || c.to.step === 'prepare')).toBe(false);
    expect(validate(r.file).filter((d) => d.rule === 'C26')).toEqual([]);
  });

  it('a step only the moved Trigger reaches moves even behind a loop', () => {
    const f = twoTriggers();
    f.workflows[0]!.connections.push({ id: 'c9', kind: 'loop', from: { step: 'prepare', port: 'plan' }, to: { step: 'prepare', port: 'ticket' }, maxAttempts: 2 });
    const r = splitWorkflow(f, 'ship', 'setup');
    expect(r.file.workflows[1]!.connections.map((c) => c.id)).toEqual(['c5', 'c6', 'c9']);
  });

  it('names the new workflow uniquely and refuses what it cannot split', () => {
    const f = twoTriggers();
    f.workflows.push({ ...structuredClone(f.workflows[0]!), id: 'setup', name: 'Other' });
    expect(splitWorkflow(f, 'ship', 'setup').workflow).toBe('setup-2');
    expect(() => splitWorkflow(f, 'ship', 'plan')).toThrow('"plan" is not a Trigger');
    expect(() => splitWorkflow(f, 'nope', 'setup')).toThrow('no workflow "nope"');
    const one = load('invalid/c2-loop-without-max-attempts.json');
    expect(() => splitWorkflow(one, 'ship', 'start')).toThrow('nothing to split');
  });
});
