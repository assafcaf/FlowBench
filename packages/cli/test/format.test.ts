import { describe, expect, it } from 'vitest';
import type { Diagnostic, DressPlan } from '@flowbench/schema';
import { DRESS_ACTIONS, diffTrees } from '@flowbench/core';
import { diagnosticLine, diffLines, planLines, validateLines, whereOf } from '../src/format.js';

const d = (level: Diagnostic['level'], rule: Diagnostic['rule'], message: string, at: Diagnostic['at'] = {}): Diagnostic => ({ rule, level, message, at });

describe('diagnostics', () => {
  it('names the place by name', () => {
    expect(whereOf({ workflow: 'ship', step: 'plan', port: 'spec' })).toBe('ship › plan.spec');
    expect(whereOf({ workflow: 'ship', connection: 'c4' })).toBe('ship › connection c4');
    expect(whereOf({ workflow: 'main', connection: 'c2', port: 'plan' })).toBe('main › connection c2 (port plan)');
    expect(whereOf({ entity: { kind: 'agent', name: 'planner' } })).toBe('agent planner');
    expect(whereOf({ pointer: '/format' })).toBe('/format');
  });

  it('summary line first, errors before warnings', () => {
    const lines = validateLines('w.json', [d('warning', 'C14', 'Output goes nowhere.'), d('error', 'C2', 'Set how many tries are allowed.', { workflow: 'ship' })]);
    expect(lines).toEqual(['w.json: 1 error, 1 warning.', 'ERROR   C2 ship: Set how many tries are allowed.', 'WARNING C14: Output goes nowhere.']);
    expect(validateLines('w.json', [])).toEqual(['w.json: valid, no problems.']);
    expect(validateLines('w.json', [d('warning', 'C14', 'x')])[0]).toBe('w.json: valid, 1 warning.');
    expect(diagnosticLine(d('error', 'S0', 'Not JSON.'))).toBe('ERROR   S0: Not JSON.');
  });
});

describe('planLines', () => {
  const plan = (steps: DressPlan['steps'], blockers: string[] = []): DressPlan => {
    const summary = Object.fromEntries(DRESS_ACTIONS.map((a) => [a, 0])) as DressPlan['summary'];
    for (const s of steps) summary[s.action]++;
    return { harness: { name: 'ship', version: '0.1.0', hash: 'h' }, steps, summary, blockers, lock: {} as DressPlan['lock'] };
  };

  it('summary, then one line per step that does something, then blockers', () => {
    const p = plan(
      [
        { path: '.claude/agents/a.md', action: 'create', policy: 'managed', reason: 'new' },
        { path: '.claude/agents/b.md', action: 'skip', policy: 'managed', reason: 'same' },
        { path: '.claude/agents/c.md', action: 'conflict', policy: 'managed', reason: 'not ours' },
        { path: 'CLAUDE.md', action: 'update', policy: 'md-block', reason: 'block' },
      ],
      ['Commit first.'],
    );
    expect(planLines('dress', 'repo', p)).toEqual([
      'Dress repo with ship 0.1.0: +1 new · ~1 changed · -0 removed · 0 kept · 1 unchanged · 1 conflict',
      'CREATE .claude/agents/a.md',
      'CONFLICT .claude/agents/c.md: not ours',
      'UPDATE CLAUDE.md',
      'BLOCKED Commit first.',
    ]);
    const needs: DressPlan['needs'] = [
      { need: 'tracker', key: 'use_tracker', choices: ['jira', 'linear'], value: 'linear' },
      { need: 'errors', key: 'use_errors', choices: ['sentry'], value: '', optional: true },
    ];
    expect(planLines('dress', 'repo', { ...plan([]), needs }).slice(1)).toEqual([
      'USES tracker: linear',
      'NEEDS errors: pick one of sentry with --use errors=<plugin> (optional: its steps run without it)',
    ]);
    expect(planLines('undress', 'repo', plan([]))[0]).toBe('Undress repo (ship 0.1.0): +0 new · ~0 changed · -0 removed · 0 kept · 0 unchanged');
  });
});

describe('diffLines', () => {
  const f = (path: string, sha256: string, target?: string) => ({ path, ...(target ? { target } : {}), content: '', executable: false, policy: 'managed' as const, lines: [], sources: [], sha256 });
  it('marks + ~ - with the target path', () => {
    const a = { files: [f('README.md', '1'), f('old.md', '2')], hash: 'a', sourceHash: 'a' };
    const b = { files: [f('README.md', '3'), f('payload/claude/agents/x.md', '4', '.claude/agents/x.md')], hash: 'b', sourceHash: 'b' };
    expect(diffLines('a', 'b', diffTrees(a, b))).toEqual([
      'a → b: +1 added · ~1 changed · -1 removed · 0 unchanged',
      '~ README.md',
      '- old.md',
      '+ payload/claude/agents/x.md → .claude/agents/x.md',
    ]);
    expect(diffLines('a', 'a2', diffTrees(a, a))).toEqual(['a and a2 compile to the same harness (2 files).']);
  });
});
