import { describe, expect, it } from 'vitest';
import { parseWorkflow, parseWorkflowText } from '../src/index.js';
import { invalidFixtures, readJson } from './fixtures.js';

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
    expect(res.diagnostics[0]!.message).toMatch(/^The file is not a FlowBench workflow: format .+\.$/);
    expect(res.diagnostics[0]!.at.pointer).toBe('/format');
  });

  it('rejects the POC mock export (flowbench.workflow/v0)', () => {
    const res = parseWorkflow(readJson('mock/pad-export.json'));
    expect(res.ok).toBe(false);
  });

  it('points into steps by id and rejects unknown keys', () => {
    const doc = readJson('pad-like/workflow.json') as { workflows: Array<{ steps: Array<Record<string, unknown>> }> };
    doc.workflows[0]!.steps[1]!.agnet = 'x';
    const res = parseWorkflow(doc);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.diagnostics[0]!.rule).toBe('S0');
    expect(res.diagnostics[0]!.at).toMatchObject({ workflow: 'ship', step: 'spec' });
  });

  it('reports bad JSON text as S0', () => {
    const res = parseWorkflowText('{ "format": ');
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.diagnostics[0]!.rule).toBe('S0');
  });
});
