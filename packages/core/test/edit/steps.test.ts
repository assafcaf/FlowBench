/** Characterization of the block edits the app and the MCP tools had as copies. Fixture:
 *  fixtures/pad-like (ship runs build as a Workflow block). */
import { describe, expect, it } from 'vitest';
import type { StepKind } from '@flowbench/schema';
import { blankStep, nestedPorts, removeStep, resyncCallers, syncWorkflowPorts, workflowPortsStale } from '../../src/index.js';
import { padLike } from '../validate/helpers.js';
import { must } from '../../src/fault.js';

const wf = (d: ReturnType<typeof padLike>, id: string) => must(d.workflows.find((w) => w.id === id), 'd.workflows.find((w) => w.id === id)');

describe('blankStep', () => {
  it('each kind starts with its fields, in file order', () => {
    const all = (['trigger', 'agent', 'script', 'check', 'gate', 'workflow', 'end'] as StepKind[]).map((k) => blankStep(k, 'x', 'X'));
    expect(all).toEqual([
      { id: 'x', kind: 'trigger', name: 'X', on: 'called', outputs: [] },
      { id: 'x', kind: 'agent', name: 'X', agent: '', task: '', inputs: [], outputs: [] },
      { id: 'x', kind: 'script', name: 'X', script: '', inputs: [], outputs: [] },
      { id: 'x', kind: 'check', name: 'X', script: '' },
      { id: 'x', kind: 'gate', name: 'X', question: 'Go ahead?', inputs: [] },
      { id: 'x', kind: 'workflow', name: 'X', workflow: '' },
      { id: 'x', kind: 'end', name: 'X', inputs: [] },
    ]);
    expect(Object.keys(blankStep('agent', 'a', 'A', { agent: 'planner' }))).toEqual(['id', 'kind', 'name', 'agent', 'task', 'inputs', 'outputs']);
  });
  it('the root workflow\'s Trigger is started by people; references are filled in', () => {
    expect(blankStep('trigger', 's', 'Start', { root: true })).toMatchObject({ on: 'manual' });
    expect(blankStep('agent', 'a', 'A', { agent: 'planner' })).toMatchObject({ agent: 'planner' });
    expect(blankStep('check', 'c', 'C', { script: 'run-tests' })).toMatchObject({ script: 'run-tests' });
    expect(blankStep('workflow', 'w', 'W', { workflow: 'build' })).toMatchObject({ workflow: 'build' });
  });
});

describe('removeStep', () => {
  it('drops its connections and every reference to it', () => {
    const d = padLike();
    const b = wf(d, 'build');
    const gone = removeStep(b, 'run-tests');
    expect(gone).toEqual(['n5', 'n6', 'n7']);
    expect(b.steps.map((s) => s.id)).toEqual(['start', 'write-tests', 'implement', 'finish']);
    expect(b.connections.map((c) => c.id)).toEqual(['n1', 'n2', 'n3', 'n4', 'n8']);
    const impl = b.steps.find((s) => s.id === 'implement');
    expect(impl?.kind === 'agent' && impl.doneWhen).toEqual([{ text: "The task's tests pass" }]);
    expect(b.layout?.positions['run-tests']).toBeUndefined();
  });
  it('clears loop exits and peers that pointed at it', () => {
    const d = padLike();
    const b = wf(d, 'build');
    const n7 = must(b.connections.find((c) => c.id === 'n7'), 'b.connections.find((c) => c.id === \'n7\')');
    n7.onExhausted = 'write-tests';
    const impl = must(b.steps.find((s) => s.id === 'implement'), 'b.steps.find((s) => s.id === \'implement\')');
    if (impl.kind === 'agent') impl.peers = ['write-tests'];
    removeStep(b, 'write-tests');
    expect(n7.onExhausted).toBeUndefined();
    expect(impl.kind === 'agent' && impl.peers).toEqual([]);
  });
});

describe('Workflow block ports', () => {
  it('come from the nested Trigger outputs and End inputs', () => {
    const d = padLike();
    expect(nestedPorts(d, 'build')).toEqual({
      inputs: [{ name: 'plan', artifact: 'plan' }, { name: 'tasks', artifact: 'task-list' }],
      outputs: [{ name: 'change', artifact: 'diff' }, { name: 'tests', artifact: 'test-suite' }],
    });
    expect(nestedPorts(d, 'nope')).toBeUndefined();
  });
  it('go stale when the nested workflow changes, and sync back', () => {
    const d = padLike();
    const block = must(wf(d, 'ship').steps.find((s) => s.id === 'build'), 'wf(d, \'ship\').steps.find((s) => s.id === \'build\')');
    expect(workflowPortsStale(d, block)).toBe(false);
    const fin = must(wf(d, 'build').steps.find((s) => s.id === 'finish'), 'wf(d, \'build\').steps.find((s) => s.id === \'finish\')');
    must(fin.inputs, 'fin.inputs').push({ name: 'log', artifact: 'note', required: false });
    expect(workflowPortsStale(d, block)).toBe(true);
    syncWorkflowPorts(d, block);
    expect(block.outputs?.map((p) => p.name)).toEqual(['change', 'tests', 'log']);
    expect(block.outputs?.[2]).toEqual({ name: 'log', artifact: 'note' });
    expect(workflowPortsStale(d, block)).toBe(false);
  });
  it('resyncCallers updates every block that runs the workflow; other kinds are left alone', () => {
    const d = padLike();
    const trig = must(wf(d, 'build').steps.find((s) => s.kind === 'trigger'), 'wf(d, \'build\').steps.find((s) => s.kind === \'trigger\')');
    trig.outputs = [{ name: 'plan', artifact: 'plan' }];
    resyncCallers(d, 'build');
    expect(wf(d, 'ship').steps.find((s) => s.id === 'build')?.inputs).toEqual([{ name: 'plan', artifact: 'plan' }]);
    const spec = must(wf(d, 'ship').steps.find((s) => s.id === 'spec'), 'wf(d, \'ship\').steps.find((s) => s.id === \'spec\')');
    const before = JSON.stringify(spec);
    syncWorkflowPorts(d, spec);
    syncWorkflowPorts(d, undefined);
    expect(JSON.stringify(spec)).toBe(before);
  });
});
