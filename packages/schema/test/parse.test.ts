import { describe, expect, it } from 'vitest';
import { parseWorkflow, parseWorkflowText } from '../src/index.js';
import { invalidFixtures, readJson } from './fixtures.js';
import { must } from './must.js';

describe('parseWorkflow', () => {
  it.each(['pad-like/workflow.json', 'pad-like/workflow.v2.json'])('accepts %s', (rel) => {
    const res = parseWorkflow(readJson(rel));
    expect(res.ok ? [] : res.diagnostics).toEqual([]);
  });

  it('the pad-like fixture uses every block kind and connection kind', () => {
    const res = parseWorkflow(readJson('pad-like/workflow.json'));
    if (!res.ok) throw new Error('fixture does not parse');
    const steps = res.value.workflows.flatMap((w) => w.steps);
    const conns = res.value.workflows.flatMap((w) => w.connections);
    expect(new Set(steps.map((s) => s.kind))).toEqual(new Set(['trigger', 'agent', 'script', 'check', 'gate', 'workflow', 'end']));
    expect(new Set(conns.map((c) => c.kind))).toEqual(new Set(['handoff', 'dispatch', 'message', 'after', 'loop']));
    expect(steps.filter((s) => s.kind === 'gate')).toHaveLength(2);
    expect(conns.some((c) => c.kind === 'dispatch' && c.forEach)).toBe(true);
    expect(res.value.params?.filter((p) => p.scope === 'target')).toHaveLength(1);
  });

  it.each(invalidFixtures().filter((f) => f.rule !== 'S0'))('$rel is shape-valid (its rule is semantic)', ({ rel }) => {
    const res = parseWorkflow(readJson(rel));
    expect(res.ok ? [] : res.diagnostics).toEqual([]);
  });

  it('the S0 fixture yields S0 with the path in the message', () => {
    const res = parseWorkflow(readJson('invalid/s0-wrong-format.json'));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.diagnostics.map((d) => d.rule)).toEqual(['S0']);
    expect(must(res.diagnostics[0], 'res.diagnostics[0]').message).toMatch(/^The file is not a FlowBench workflow: format .+\.$/);
    expect(must(res.diagnostics[0], 'res.diagnostics[0]').at.pointer).toBe('/format');
  });

  it('rejects the POC mock export (flowbench.workflow/v0)', () => {
    const res = parseWorkflow(readJson('mock/pad-export.json'));
    expect(res.ok).toBe(false);
  });

  it('points into steps by id and rejects unknown keys', () => {
    const doc = readJson('pad-like/workflow.json') as { workflows: Array<{ steps: Array<Record<string, unknown>> }> };
    must(must(doc.workflows[0], 'doc.workflows[0]').steps[1], 'doc.workflows[0].steps[1]')['agnet'] = 'x';
    const res = parseWorkflow(doc);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(must(res.diagnostics[0], 'res.diagnostics[0]').rule).toBe('S0');
    expect(must(res.diagnostics[0], 'res.diagnostics[0]').at).toMatchObject({ workflow: 'ship', step: 'spec' });
  });

  it('reports bad JSON text as S0', () => {
    const res = parseWorkflowText('{ "format": ');
    expect(res.ok).toBe(false);
    if (!res.ok) expect(must(res.diagnostics[0], 'res.diagnostics[0]').rule).toBe('S0');
  });
});

describe('where a shape error points', () => {
  type Loose = Record<string, unknown>;
  type Pad = { workflows: Array<Loose & { steps: unknown[]; connections: Loose[] }> };
  const pad = (): Pad => readJson('pad-like/workflow.json') as Pad;
  const firstAt = (json: unknown) => {
    const res = parseWorkflow(json);
    if (res.ok) throw new Error('expected a shape error');
    return must(res.diagnostics[0], 'the first diagnostic').at;
  };
  it('names the workflow and the connection', () => {
    const f = pad();
    const wf = must(f.workflows[0], 'a workflow');
    const c = must(wf.connections[0], 'a connection');
    c['kind'] = 'teleport';
    expect(firstAt(f)).toEqual({ pointer: '/workflows/0/connections/0/kind', workflow: wf['id'], connection: c['id'] });
  });
  it('names the workflow and the step', () => {
    const f = pad();
    const wf = must(f.workflows[0], 'a workflow');
    const s = must(wf.steps[1], 'a step') as Loose;
    s['kind'] = 'teleport';
    expect(firstAt(f)).toMatchObject({ workflow: wf['id'], step: s['id'] });
  });
  it('leaves out an id the file does not give', () => {
    const f = pad();
    const wf = must(f.workflows[0], 'a workflow');
    wf['id'] = 7;
    wf.steps[0] = { kind: 'teleport' };
    const at = firstAt(f);
    expect(at.workflow).toBeUndefined();
    expect(at.step).toBeUndefined();
    const g = pad();
    must(g.workflows[0], 'a workflow').steps[0] = 'not a step';
    expect(firstAt(g)).toMatchObject({ pointer: '/workflows/0/steps/0' });
    expect(firstAt(g).step).toBeUndefined();
  });
  it('reads a key whose value is undefined as absent, and leaves values it does not copy for the schema to judge', () => {
    const f = pad() as unknown as Loose;
    f['params'] = undefined;
    expect(parseWorkflow(f).ok).toBe(true);
    const g = pad() as unknown as Loose;
    g['harness'] = new Date(0);
    expect(firstAt(g).pointer).toMatch(/^\/harness/);
    const h = pad() as unknown as Loose;
    let deep: unknown = 'bottom';
    for (let i = 0; i < 40; i += 1) deep = { deeper: deep, gone: undefined };
    h['harness'] = deep;
    h['root'] = null;
    expect(parseWorkflow(h).ok).toBe(false);
  });
});
