/**
 * ADR-0052: a block's name and a Workflow block's ports are derived from what the block uses; a
 * stored name is an override. These tests pin the derivation, its numbering, the migration and
 * the two rules that come with it (F29, F30).
 */
import { describe, expect, it } from 'vitest';
import type { Step, Workflow, WorkflowFile } from '@flowbench/schema';
import { adoptDerived, callPorts, compile, runPlan, stepName, stepNames, validate, withStepNames, workflowPorts } from '../../src/index.js';
import { COMPILER_VERSION, KIT_STUB } from '../kit-stub.js';
import { padLike } from '../validate/helpers.js';
import { must } from '../../src/fault.js';

const opts = { kit: KIT_STUB, compilerVersion: COMPILER_VERSION };
const wfOf = (f: WorkflowFile, id: string): Workflow => must(f.workflows.find((w) => w.id === id), `workflow ${id}`);
const stepOf = (f: WorkflowFile, wf: string, id: string): Step => must(wfOf(f, wf).steps.find((s) => s.id === id), `step ${id}`);
/** pad-like with every name dropped, as a file saved after ADR-0052 would be when nobody typed one. */
function unnamed(): WorkflowFile {
  const f = padLike();
  for (const wf of f.workflows) for (const s of wf.steps) delete s.name;
  return f;
}
/** pad-like as a file saved before ADR-0052 stored it: every block's name, and the ports of each
 *  Workflow block copied from its workflow. */
function legacy(): WorkflowFile {
  const f = padLike();
  const named = withStepNames(f);
  for (const wf of f.workflows)
    for (const s of wf.steps) {
      s.name = must(named.workflows.find((w) => w.id === wf.id)?.steps.find((x) => x.id === s.id)?.name, `the name of ${s.id}`);
      if (s.kind !== 'workflow') continue;
      const p = must(callPorts(f, s.workflow), `the ports of ${s.workflow}`);
      s.inputs = p.inputs.map((x) => ({ name: x.name, ...(x.artifact ? { artifact: x.artifact } : {}) }));
      s.outputs = p.outputs.map((x) => ({ name: x.name, ...(x.artifact ? { artifact: x.artifact } : {}) }));
    }
  return f;
}
const agentStep = (id: string, agent: string): Step => ({ id, kind: 'agent', agent, task: 'Do it.' });

describe('derived names', () => {
  it('each kind shows what it uses', () => {
    const f = unnamed();
    const ship = stepNames(f).get('ship');
    expect(ship?.get('start')).toBe('Start');
    expect(ship?.get('done')).toBe('Done');
    expect(ship?.get('plan')).toBe('Planner');
    expect(ship?.get('build')).toBe(wfOf(f, 'build').name);
    expect(ship?.get('approve-spec')).toBe('Approve spec');
    expect(stepName(f, 'build', 'run-tests')).toBe('Run tests');
  });

  it('a Workflow block follows its workflow when the workflow is renamed', () => {
    const f = unnamed();
    wfOf(f, 'build').name = 'Build and test';
    expect(stepName(f, 'ship', 'build')).toBe('Build and test');
  });

  it('a name of its own wins and is never renumbered', () => {
    const f = unnamed();
    stepOf(f, 'ship', 'plan').name = 'Plan the work';
    expect(stepName(f, 'ship', 'plan')).toBe('Plan the work');
  });

  it('numbers come from the order blocks were added, never from where they sit', () => {
    const f = unnamed();
    const ship = wfOf(f, 'ship');
    ship.steps.push(agentStep('p2', 'planner'), agentStep('p3', 'planner'));
    const before = stepNames(f).get('ship');
    expect([before?.get('plan'), before?.get('p2'), before?.get('p3')]).toEqual(['Planner', 'Planner 2', 'Planner 3']);
    // moving blocks on the canvas changes nothing
    ship.layout = { positions: { p3: { x: 0, y: 0 }, p2: { x: 10, y: 0 }, plan: { x: 900, y: 0 } } };
    // a block added later never takes a number another block shows
    ship.steps.push(agentStep('p4', 'planner'));
    const after = stepNames(f).get('ship');
    expect([after?.get('plan'), after?.get('p2'), after?.get('p3'), after?.get('p4')]).toEqual(['Planner', 'Planner 2', 'Planner 3', 'Planner 4']);
  });

  it('after the migration the validator and the compiler see the same names and plan', () => {
    const migrated = legacy();
    adoptDerived(migrated);
    expect(validate(migrated)).toEqual(validate(legacy()));
    const plan = (f: WorkflowFile) => {
      const r = runPlan(f);
      if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
      return r.plan;
    };
    expect(plan(migrated)).toEqual(plan(legacy()));
    // Every file but the copies of the source, their line map and hashes: the source did change.
    const SOURCE = ['harness.json', 'harness.lock.json', 'origins.json', 'manifest.json', 'payload/flowbench/workflow.json', 'payload/flowbench/manifest.json'];
    const files = (f: WorkflowFile) =>
      must(compile(f, opts).tree, 'the compiled tree')
        .files.filter((x) => !SOURCE.includes(x.path))
        .map((x) => [x.path, x.content]);
    expect(files(migrated).length).toBeGreaterThan(10);
    expect(files(migrated)).toEqual(files(legacy()));
    const names = (f: WorkflowFile) => withStepNames(f).workflows.map((w) => w.steps.map((s) => s.name));
    expect(names(migrated)).toEqual(names(legacy()));
  });
});

describe('the migration (adoptDerived)', () => {
  it('drops names the block would show anyway and the ports a Workflow block gets from its workflow', () => {
    const f = legacy();
    const shown = stepNames(f);
    const r = adoptDerived(f);
    expect(r.names).toBeGreaterThan(0);
    expect(r.ports).toBe(1);
    expect(stepOf(f, 'ship', 'done').name).toBeUndefined();
    expect(stepOf(f, 'ship', 'start').name).toBe('Ship');
    const build = stepOf(f, 'ship', 'build');
    expect(build.kind === 'workflow' && build.inputs).toBe(undefined);
    expect(stepNames(f)).toEqual(shown);
  });

  it('keeps a name the person chose, and one whose loss would renumber another block', () => {
    const f = legacy();
    const ship = wfOf(f, 'ship');
    stepOf(f, 'ship', 'plan').name = 'Plan the work';
    ship.steps.push({ ...agentStep('p2', 'planner'), name: 'Planner' });
    const shown = stepNames(f);
    adoptDerived(f);
    expect(stepOf(f, 'ship', 'plan').name).toBe('Plan the work');
    // the second block named "Planner" would become "Planner" too only if the first lost its name
    expect(stepNames(f)).toEqual(shown);
  });

  it('runs twice to the same file', () => {
    const f = legacy();
    adoptDerived(f);
    const once = structuredClone(f);
    expect(adoptDerived(f)).toEqual({ names: 0, ports: 0 });
    expect(f).toEqual(once);
  });
});

describe('derived port types', () => {
  it('an untyped input takes the type of the wires that feed it; the file is not changed', () => {
    const f = padLike();
    const ship = wfOf(f, 'ship');
    const gate = stepOf(f, 'ship', 'approve-spec');
    if (gate.kind !== 'gate') throw new Error('gate expected');
    const input = must(gate.inputs?.[0], 'the gate input');
    const typed = input.artifact;
    delete input.artifact;
    const p = workflowPorts(ship, f).get('approve-spec');
    expect(p?.inputs[0]).toMatchObject({ artifact: typed, derived: true });
    expect(input.artifact).toBeUndefined();
    expect(validate(f).filter((d) => d.level === 'error')).toEqual([]);
  });

  it('wires that disagree leave the input untyped and the validator names both (F29)', () => {
    const f = padLike();
    const ship = wfOf(f, 'ship');
    const gate = stepOf(f, 'ship', 'approve-spec');
    if (gate.kind !== 'gate') throw new Error('gate expected');
    const port = must(gate.inputs?.[0], 'the gate input');
    delete port.artifact;
    ship.connections.push({ id: 'odd', kind: 'handoff', from: { step: 'start', port: 'request' }, to: { step: 'approve-spec', port: port.name } });
    const p = workflowPorts(ship, f).get('approve-spec')?.inputs[0];
    expect(p?.artifact).toBeUndefined();
    expect(p?.conflict).toContain('odd');
    const f29 = validate(f).filter((d) => d.rule === 'F29');
    expect(f29).toHaveLength(1);
    expect(f29[0]?.level).toBe('error');
    expect(f29[0]?.message).toMatch(/gets .* from "Ship" and .* from "Write spec"|gets .* from "Write spec" and .* from "Ship"/);
  });

  it('two blocks showing one name is a warning (F30), not an error', () => {
    const f = padLike();
    stepOf(f, 'ship', 'approve-spec').name = 'plan';
    stepOf(f, 'ship', 'plan').name = 'Plan';
    const f30 = validate(f).filter((d) => d.rule === 'F30');
    expect(f30).toHaveLength(1);
    expect(f30[0]?.level).toBe('warning');
  });
});
