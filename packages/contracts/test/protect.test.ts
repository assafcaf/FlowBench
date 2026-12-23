/** ADR-0066: how a protected part is found, compared and named, over any document shape. */
import { describe, expect, it } from 'vitest';
import { distinctParts, protectedAbsent, protectedPartWords, protectedTouched, type ProtectedPart, type WorkflowDocument } from '../src/index.js';

const RAW = {
  format: 'flowbench.workflow/v1',
  harness: { name: 'h' },
  params: [{ name: 'tests', value: 'npm test' }],
  library: { agents: [{ name: 'judge', model: 'a' }], scripts: [{ name: 'run', command: 'x' }], from: { agents: {} } },
  workflows: [
    {
      id: 'main',
      name: 'Main',
      steps: [
        { id: 'go', kind: 'trigger' },
        { id: 'check', kind: 'agent', agent: 'judge' },
        { id: 'sub', kind: 'workflow', workflow: 'inner' },
        { id: 'run', kind: 'check', script: 'run' },
      ],
      connections: [
        { id: 'c1', from: { step: 'go' }, to: { step: 'check' } },
        { id: 'c2', from: { step: 'check' }, to: { step: 'sub' } },
      ],
      layout: { a: 1 },
    },
    { id: 'inner', name: 'Inner', steps: [], connections: [] },
  ],
  root: 'main',
};
const DOC = RAW as unknown as WorkflowDocument;
type Raw = typeof RAW;
type Wf = { layout?: unknown; steps: Array<Record<string, unknown>>; connections: unknown[] };
const main = (d: Raw): Wf => d.workflows[0] as unknown as Wf;
const stepOf = (d: Raw, i: number): Record<string, unknown> => main(d).steps[i] ?? {};

const edit = (f: (d: Raw & Record<string, unknown>) => void): WorkflowDocument => {
  const d = structuredClone(RAW);
  f(d);
  return d as unknown as WorkflowDocument;
};

const JUDGE: ProtectedPart = { kind: 'entity', collection: 'agents', name: 'judge' };
const RUN: ProtectedPart = { kind: 'entity', collection: 'scripts', name: 'run' };
const INNER: ProtectedPart = { kind: 'workflow', workflow: 'inner' };
const CHECK: ProtectedPart = { kind: 'step', workflow: 'main', step: 'check' };
const TESTS: ProtectedPart = { kind: 'param', name: 'tests' };

describe('protected parts (ADR-0066)', () => {
  it('names each kind of part in plain words', () => {
    expect([JUDGE, INNER, CHECK, TESTS].map(protectedPartWords)).toEqual(['agents "judge"', 'workflow "inner"', 'step "check" in workflow "main" (with its connections)', 'parameter "tests"']);
  });

  it('finds the parts a document holds and keeps each part once', () => {
    expect(protectedAbsent([JUDGE, RUN, INNER, CHECK, TESTS], DOC)).toEqual([]);
    const ghosts: ProtectedPart[] = [{ kind: 'entity', collection: 'from', name: 'x' }, { kind: 'step', workflow: 'inner', step: 'x' }, { kind: 'workflow', workflow: 'x' }, { kind: 'param', name: 'x' }];
    expect(protectedAbsent(ghosts, DOC)).toEqual(ghosts);
    // a document of another shape holds none of them, and nothing throws
    const odd = { format: 'f', harness: { name: 'h' }, library: [], workflows: { main: 1 }, params: 'no' } as unknown as WorkflowDocument;
    expect(protectedAbsent([JUDGE, INNER, CHECK, TESTS], odd)).toEqual([JUDGE, INNER, CHECK, TESTS]);
    expect(distinctParts([JUDGE, TESTS, { name: 'judge', collection: 'agents', kind: 'entity' }])).toEqual([JUDGE, TESTS]);
  });

  it('reads a change, an addition or a removal of a part, of a connection of a step, and of what points at a part', () => {
    expect(protectedTouched([JUDGE, RUN, INNER, CHECK, TESTS], DOC, edit((d) => (main(d).layout = { a: 2 })))).toEqual([]);
    expect(protectedTouched([CHECK], DOC, edit((d) => main(d).connections.pop()))).toEqual([CHECK]);
    expect(protectedTouched([CHECK], DOC, edit((d) => main(d).connections.reverse()))).toEqual([]);
    expect(protectedTouched([INNER], DOC, edit((d) => (stepOf(d, 2)['workflow'] = 'main')))).toEqual([INNER]);
    expect(protectedTouched([RUN], DOC, edit((d) => (stepOf(d, 3)['script'] = 7)))).toEqual([RUN]);
    expect(protectedTouched([TESTS], DOC, edit((d) => (d.params = [])))).toEqual([TESTS]);
    expect(protectedTouched([INNER, JUDGE], DOC, edit((d) => (d.root = 'inner')))).toEqual([INNER]);
    expect(protectedTouched([JUDGE], DOC, edit((d) => ((d.library.from as Record<string, unknown>)['agents'] = { judge: 1 })))).toEqual([]);
    // undefined keys read as absent, as JSON writes them
    expect(protectedTouched([JUDGE], DOC, edit((d) => ((d.library.agents[0] as Record<string, unknown>)['extra'] = undefined)))).toEqual([]);
  });
});
