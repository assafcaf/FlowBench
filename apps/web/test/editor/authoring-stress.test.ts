/**
 * What building realistic workflows on the canvas found (stress test, 2026-12-06): a sub-workflow
 * put on a wire stays wired, typing an output carries on through a Gate, a Gate's decision can
 * run per item, deleting a block rejoins its neighbours, a removed decision takes its wires with
 * it, a new Library entity takes the name typed, and a workflow rename carries to its blocks.
 */
import { validate, workflowPorts } from '@flowbench/core';
import type { Step, WorkflowFile } from '@flowbench/schema';
import { beforeEach, describe, expect, it } from 'vitest';
import { cannotCarry, spliceOwn } from '../../src/canvas/actions';
import { carriedPort } from '../../src/canvas/QuickAdd';
import { addStep, addWorkflow, newEntity, removeStepJoining, renameWorkflow, setDecisions, spliceStep, wfOf } from '../../src/store/ops';
import { buildFlow } from '../../src/canvas/derive';
import { nameNow } from '../../src/store/names';
import { exampleDoc } from '../../src/store/persist';

let doc: WorkflowFile;
let wf: string;
beforeEach(() => {
  doc = exampleDoc();
  // nothing typed yet, as in a new project: no "request" artifact type
  doc.library.artifacts = doc.library.artifacts.filter((a) => a.name !== 'request');
  // a started workflow: Start → Done by a hand-off of "request"
  wf = addWorkflow(doc, 'Payments', true);
});

const wires = (d: WorkflowFile, w: string) => wfOf(d, w)!.connections.map((c) => `${c.kind} ${c.from.step}.${c.from.port ?? ''}->${c.to.step}.${c.to.port ?? ''}`).sort();
/** Diagnostics in the workflow under test (the example's own workflows use the dropped type). */
const here = (d: WorkflowFile) => validate(d).filter((x) => x.at.workflow === wf);
const errors = (d: WorkflowFile) => here(d).filter((x) => x.level === 'error');
const stepOf = (d: WorkflowFile, w: string, id: string): Step => wfOf(d, w)!.steps.find((s) => s.id === id)!;

describe('a sub-workflow put on a wire', () => {
  it('a new one takes what the wire carries and gives it back, so it goes on the wire wired', () => {
    const c = wfOf(doc, wf)!.connections[0]!;
    const carry = carriedPort(doc, wf, { splice: c.id });
    expect(carry).toEqual({ name: 'request' });
    const nested = addWorkflow(doc, 'Build each item', false, carry);
    expect(wires(doc, nested)).toEqual(['handoff start.request->done.request']);
    expect(cannotCarry(doc, c, nested)).toBe('');
    const r = spliceOwn(doc, wf, c, 'workflow', { workflow: nested });
    expect(wires(doc, wf)).toEqual([`handoff ${r!.id}.request->done.request`, `handoff start.request->${r!.id}.request`]);
    expect(errors(doc)).toEqual([]);
  });

  it('one that takes nothing is refused before anything changes, so the wire stays', () => {
    const c = wfOf(doc, wf)!.connections[0]!;
    const empty = addWorkflow(doc, 'Empty');
    expect(cannotCarry(doc, c, empty)).toMatch(/"Empty" takes nothing/);
    expect(wires(doc, wf)).toEqual(['handoff start.request->done.request']);
  });

  it('on a wire out of a Gate, it is named for what the receiver takes, not for the decision', () => {
    const g = spliceStep(doc, wf, wfOf(doc, wf)!.connections[0]!.id, 'gate')!;
    const out = wfOf(doc, wf)!.connections.find((c) => c.from.step === g.id && c.from.port === 'approve')!;
    expect(carriedPort(doc, wf, { splice: out.id })?.name).toBe('request');
  });
});

describe('types and fan-out', () => {
  it('typing an output types the inputs it feeds, on through a Gate, without writing them (ADR-0052)', () => {
    const a = addStep(doc, wf, 'agent', { agent: 'planner' });
    const w = wfOf(doc, wf)!;
    const agent = stepOf(doc, wf, a);
    if (agent.kind !== 'agent') throw new Error('agent step expected');
    agent.inputs = [{ name: 'in' }];
    agent.outputs = [{ name: 'out' }];
    w.connections = [
      { id: 'x1', kind: 'handoff', from: { step: 'start', port: 'request' }, to: { step: a, port: 'in' } },
      { id: 'x2', kind: 'handoff', from: { step: a, port: 'out' }, to: { step: 'done', port: 'request' } },
    ];
    const g = spliceStep(doc, wf, 'x2', 'gate')!;
    const fix = addStep(doc, wf, 'agent', { agent: 'builder' });
    const fixer = stepOf(doc, wf, fix);
    if (fixer.kind !== 'agent') throw new Error('agent step expected');
    fixer.inputs = [{ name: 'items' }];
    const into = w.connections.find((c) => c.from.step === g.id && c.from.port === 'approve')!;
    into.to = { step: fix, port: 'items' };
    agent.outputs[0]!.artifact = 'tasks';
    const ports = workflowPorts(w, doc);
    expect(ports.get(g.id)?.inputs[0]).toMatchObject({ artifact: 'tasks', derived: true });
    expect(ports.get(g.id)?.outputs.find((p) => p.name === 'approve')?.artifact).toBe('tasks');
    expect(ports.get(fix)?.inputs[0]).toMatchObject({ name: 'items', artifact: 'tasks', derived: true });
    // derived, never stored: the person's file keeps the input as they left it
    expect(fixer.inputs[0]?.artifact).toBeUndefined();
    agent.outputs[0]!.artifact = 'plan';
    expect(workflowPorts(w, doc).get(fix)?.inputs[0]?.artifact).toBe('plan');
  });

  it('a dispatch out of a Gate can run once per item of what the Gate passes on (core accepts it)', () => {
    const g = spliceStep(doc, wf, wfOf(doc, wf)!.connections[0]!.id, 'gate')!;
    const nested = addWorkflow(doc, 'Per item', false, { name: 'request' });
    const out = wfOf(doc, wf)!.connections.find((c) => c.from.step === g.id && c.from.port === 'approve')!;
    spliceOwn(doc, wf, out, 'workflow', { workflow: nested });
    const d = wfOf(doc, wf)!.connections.find((c) => c.from.step === g.id && c.from.port === 'approve')!;
    d.kind = 'dispatch';
    d.forEach = 'approve';
    expect(here(doc).filter((x) => x.rule === 'F9')).toEqual([]);
  });
});

describe('editing without breaking the flow', () => {
  it('deleting a block on one line joins its neighbours with the wire that came in', () => {
    const writer = newEntity(doc, 'agent', 'writer');
    const a = spliceOwn(doc, wf, wfOf(doc, wf)!.connections[0]!, 'agent', { agent: writer })!.id;
    expect(removeStepJoining(doc, wf, a)).toEqual({ from: 'Start', to: 'Done' });
    expect(wires(doc, wf)).toEqual(['handoff start.request->done.request']);
    // back to Start → Done: nothing broken, only no step yet. Another started workflow of this
    // project has steps, so runs start there: a warning (F34), not F31 (QA P13-1).
    expect(errors(doc).map((x) => x.rule)).toEqual([]);
    expect(here(doc).filter((x) => x.rule === 'F34' || x.rule === 'F31').map((x) => [x.rule, x.level])).toEqual([['F34', 'warning']]);
  });

  it('a block with two ways out is removed as it is: nothing is guessed', () => {
    const g = spliceStep(doc, wf, wfOf(doc, wf)!.connections[0]!.id, 'gate')!;
    const w = wfOf(doc, wf)!;
    const extra = addStep(doc, wf, 'end', { name: 'Stopped' });
    const gate = stepOf(doc, wf, g.id);
    if (gate.kind !== 'gate') throw new Error('gate expected');
    setDecisions(doc, wf, gate, ['approve', 'reject', 'stop']);
    w.connections.push({ id: 'x9', kind: 'after', from: { step: g.id, port: 'stop' }, to: { step: extra } });
    expect(removeStepJoining(doc, wf, g.id)).toBeUndefined();
    expect(w.connections.some((c) => c.from.step === g.id || c.to.step === g.id)).toBe(false);
  });

  it('removing a decision removes its wires, so no wire starts at a port the Gate no longer has', () => {
    const g = spliceStep(doc, wf, wfOf(doc, wf)!.connections[0]!.id, 'gate')!;
    const gate = stepOf(doc, wf, g.id);
    if (gate.kind !== 'gate') throw new Error('gate expected');
    setDecisions(doc, wf, gate, ['reject', 'fix', 'close']);
    expect(wfOf(doc, wf)!.connections.some((c) => c.from.step === g.id && c.from.port === 'approve')).toBe(false);
    expect(here(doc).filter((x) => x.rule === 'F1')).toEqual([]);
    // three decisions: the message guesses no direction
    expect(here(doc).find((x) => x.rule === 'C22' && x.at.port === 'fix')?.message).toBe(`Decision "fix" of "${nameNow(doc, wf, g.id)}" is not connected. Connect it to the step it leads to, or an End.`);
  });

  it('a wire from a port that is gone offers Remove', () => {
    const c = wfOf(doc, wf)!.connections[0]!;
    c.from.port = 'gone';
    expect(here(doc).find((x) => x.rule === 'F1')?.fix?.action).toBe('remove');
  });
});

describe('names', () => {
  it('a new Library entity takes the name typed in the picker, made a unique slug', () => {
    expect(newEntity(doc, 'agent', 'Bug Triager')).toBe('bug-triager');
    expect(newEntity(doc, 'agent', 'Bug Triager')).toBe('bug-triager-2');
    expect(newEntity(doc, 'agent')).toBe('new-agent');
  });

  it('a new agent pins no model: it runs on its harness\'s default until one is picked (authoring #23)', () => {
    const name = newEntity(doc, 'agent', 'Model free');
    const a = doc.library.agents.find((x) => x.name === name);
    expect(a).toBeDefined();
    expect(a && 'model' in a).toBe(false);
  });

  it('a script block shows its script\'s name without storing one (ADR-0052)', () => {
    const id = addStep(doc, wf, 'check', { script: 'run-tests' });
    expect(id).toBe('run-tests');
    expect(stepOf(doc, wf, id).name).toBeUndefined();
    expect(nameNow(doc, wf, id)).toBe('Run tests');
  });

  it('renaming a workflow renames the blocks that show its name, not ones named on purpose', () => {
    const nested = addWorkflow(doc, 'New workflow');
    const a = addStep(doc, wf, 'workflow', { workflow: nested });
    const b = addStep(doc, wf, 'workflow', { workflow: nested, name: 'Each item' });
    renameWorkflow(doc, nested, 'Build each item');
    expect(wfOf(doc, nested)!.name).toBe('Build each item');
    expect(nameNow(doc, wf, a)).toBe('Build each item');
    expect(stepOf(doc, wf, a).name).toBeUndefined();
    expect(nameNow(doc, wf, b)).toBe('Each item');
    // the canvas draws what the block shows, with nothing stored on it
    const labels = buildFlow(doc, wf, []).nodes.map((n) => n.ariaLabel ?? '');
    expect(labels.some((l) => l.includes('Build each item'))).toBe(true);
    expect(labels.some((l) => l.includes('Each item,') || l.endsWith('Each item'))).toBe(true);
  });
});
