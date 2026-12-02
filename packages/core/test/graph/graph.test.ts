import { describe, expect, it } from 'vitest';
import type { Workflow } from '@flowbench/schema';
import { buildGraph, cyclesOf, downstreamOf, fileGraph, nestingCycles, reachable, stagesOf, workflowPorts } from '../../src/index.js';
import { load, padLike } from '../validate/helpers.js';
import { must } from '../../src/fault.js';

const wfOf = (id: string) => must(padLike().workflows.find((w) => w.id === id), 'padLike().workflows.find((w) => w.id === id)');

describe('stages (Kahn, ties by step order)', () => {
  it('main workflow is a chain with the loop edges removed', () => {
    const st = stagesOf(buildGraph(wfOf('ship')));
    expect(st.stages).toEqual([['start'], ['spec'], ['approve-spec'], ['plan'], ['build'], ['summarize'], ['approve-change'], ['done']]);
    expect(st.cyclic).toEqual([]);
  });
  it('an after connection orders; messages do not', () => {
    expect(stagesOf(buildGraph(wfOf('build'))).stages).toEqual([['start'], ['write-tests'], ['implement'], ['run-tests'], ['finish']]);
    const wf = wfOf('build');
    wf.connections = wf.connections.filter((c) => c.kind !== 'after');
    expect(stagesOf(buildGraph(wf)).stages).toEqual([['start'], ['write-tests', 'implement'], ['run-tests'], ['finish']]);
  });
  it('steps on a cycle are not placed', () => {
    const wf: Workflow = { id: 'w', name: 'W', description: '', steps: [
      { id: 't', kind: 'trigger', name: 'T', on: 'manual' },
      { id: 'a', kind: 'end', name: 'A' }, { id: 'b', kind: 'end', name: 'B' }],
      connections: [
        { id: 'c1', kind: 'after', from: { step: 't' }, to: { step: 'a' } },
        { id: 'c2', kind: 'after', from: { step: 'a' }, to: { step: 'b' } },
        { id: 'c3', kind: 'after', from: { step: 'b' }, to: { step: 'a' } }] };
    const g = buildGraph(wf);
    expect(stagesOf(g).cyclic).toEqual(['a', 'b']);
    const cyc = cyclesOf(g);
    expect(cyc).toHaveLength(1);
    expect(must(cyc[0], 'cyc[0]').path).toEqual(['a', 'b']);
    expect(must(cyc[0], 'cyc[0]').closing.id).toBe('c3');
  });
});

describe('reachability', () => {
  it('reaches every step from the trigger and finds what comes after a step', () => {
    const g = buildGraph(wfOf('ship'));
    expect(reachable(g, ['start'], ['handoff', 'dispatch', 'after', 'loop']).size).toBe(g.steps.length);
    expect([...downstreamOf(g, 'plan')].sort()).toEqual(['approve-change', 'build', 'done', 'summarize']);
    expect(downstreamOf(g, 'done').size).toBe(0);
  });
});

describe('depth', () => {
  it('a dispatch target is one level below its source', () => {
    const fg = fileGraph(padLike());
    expect(must(fg.depth.get('build'), 'fg.depth.get(\'build\')').get('implement')).toBe(1);
    expect(must(fg.depth.get('build'), 'fg.depth.get(\'build\')').get('write-tests')).toBe(0);
    expect(must(fg.depth.get('ship'), 'fg.depth.get(\'ship\')').get('build')).toBe(0);
  });
  it('a chain of dispatches adds up', () => {
    const fg = fileGraph(load('invalid/f10-dispatch-too-deep.json'));
    expect(['d1', 'd2', 'd3', 'd4', 'plan'].map((s) => must(fg.depth.get('ship'), 'fg.depth.get(\'ship\')').get(s))).toEqual([1, 2, 3, 4, 0]);
  });
  it('a nested workflow reached by dispatch starts one level down', () => {
    const f = padLike();
    const ship = must(f.workflows[0], 'f.workflows[0]');
    must(ship.connections.find((c) => c.id === 'r5'), 'ship.connections.find((c) => c.id === \'r5\')').kind = 'dispatch';
    const fg = fileGraph(f);
    expect(must(fg.depth.get('ship'), 'fg.depth.get(\'ship\')').get('build')).toBe(1);
    expect(must(fg.depth.get('build'), 'fg.depth.get(\'build\')').get('implement')).toBe(2);
  });
  it('finds workflows that contain themselves', () => {
    expect(nestingCycles(load('invalid/c29-workflow-contains-itself.json'))).toEqual([[{ workflow: 'inner', block: 'again' }]]);
    expect(nestingCycles(padLike())).toEqual([]);
  });
});

describe('ports', () => {
  it('types fixed check and gate ports', () => {
    const f = padLike();
    const build = workflowPorts(must(f.workflows[1], 'f.workflows[1]'), f.library);
    expect(build.get('run-tests')).toEqual({
      inputs: [{ name: 'in', artifact: 'diff', required: true, fixed: true }],
      outputs: [
        { name: 'pass', artifact: 'diff', required: false, fixed: true },
        { name: 'fail', artifact: 'report', required: false, fixed: true },
      ],
    });
    const ship = workflowPorts(must(f.workflows[0], 'f.workflows[0]'), f.library);
    expect(must(ship.get('approve-spec'), 'ship.get(\'approve-spec\')').outputs.map((p) => [p.name, p.artifact])).toEqual([['approve', 'spec'], ['reject', 'spec']]);
    expect(must(build.get('implement'), 'build.get(\'implement\')').inputs.map((p) => [p.name, p.required])).toEqual([['tasks', true], ['notes', false]]);
  });
});
