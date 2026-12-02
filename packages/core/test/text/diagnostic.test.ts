/** whereOf and diagnosticLine: where a diagnostic points, by name, workflow first, in one line. */
import { describe, expect, it } from 'vitest';
import type { Diagnostic, DiagnosticTarget } from '@flowbench/schema';
import { diagnosticLine, whereOf } from '../../src/index.js';

describe('whereOf', () => {
  const cases: Array<[DiagnosticTarget, string]> = [
    [{ workflow: 'main', step: 'review' }, 'main › review'],
    [{ workflow: 'main', step: 'review', port: 'plan' }, 'main › review.plan'],
    [{ workflow: 'main', connection: 'c2', port: 'plan' }, 'main › connection c2 (port plan)'],
    [{ workflow: 'main', step: 'review', connection: 'c2', port: 'plan' }, 'main › review.plan › connection c2'],
    [{ workflow: 'main', connection: 'c2' }, 'main › connection c2'],
    [{ workflow: 'main', port: 'plan' }, 'main › port plan'],
    [{ step: 'review' }, 'review'],
    [{ entity: { kind: 'agent', name: 'planner' } }, 'agent planner'],
    [{ workflow: 'main', entity: { kind: 'skill', name: 'tdd' } }, 'main, skill tdd'],
    [{ pointer: '/library/agents/0' }, '/library/agents/0'],
    [{ workflow: 'main', pointer: '/workflows/0' }, 'main'],
    [{}, ''],
  ];
  for (const [at, want] of cases) it(`${JSON.stringify(at)} → "${want}"`, () => {
    expect(whereOf(at)).toBe(want);
  });
});

describe('diagnosticLine', () => {
  const d = (level: Diagnostic['level'], at: DiagnosticTarget): Diagnostic => ({ rule: 'C12', level, message: 'Input plan is not connected.', at });
  it('pads both levels to one width and names where it points', () => {
    expect(diagnosticLine(d('error', { workflow: 'main', step: 'review', port: 'plan' }))).toBe('ERROR   C12 main › review.plan: Input plan is not connected.');
    expect(diagnosticLine(d('warning', { workflow: 'main' }))).toBe('WARNING C12 main: Input plan is not connected.');
  });
  it('leaves the place out when the diagnostic points nowhere', () => {
    expect(diagnosticLine(d('error', {}))).toBe('ERROR   C12: Input plan is not connected.');
  });
});
