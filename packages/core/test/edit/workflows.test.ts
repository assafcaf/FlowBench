/** The one new-workflow shape (the shape the app's canvas used to make by rewriting an After). */
import { describe, expect, it } from 'vitest';
import { addWorkflow, newWorkflow, validate } from '../../src/index.js';
import { mini, padLike } from '../validate/helpers.js';
import { must } from '../../src/fault.js';

describe('newWorkflow', () => {
  it('a started one: Trigger → End joined by a hand-off of the request', () => {
    const d = padLike();
    expect(newWorkflow(d, { id: 'triage', name: 'Triage', started: true })).toEqual({
      id: 'triage',
      name: 'Triage',
      description: '',
      steps: [
        { id: 'start', kind: 'trigger', on: 'manual', command: 'triage', outputs: [{ name: 'request', artifact: 'request' }] },
        { id: 'done', kind: 'end', inputs: [{ name: 'request', artifact: 'request' }] },
      ],
      connections: [{ id: 'start-done', kind: 'handoff', from: { step: 'start', port: 'request' }, to: { step: 'done', port: 'request' } }],
    });
  });

  it('the request is untyped when the Library has no such artifact type; the command is made unique', () => {
    const d = mini();
    d.library.artifacts = d.library.artifacts.filter((a) => a.name !== 'request');
    const taken = must(d.workflows[0], 'd.workflows[0]').steps.find((s) => s.kind === 'trigger');
    const cmd = taken?.kind === 'trigger' ? (taken.command ?? taken.id) : 'x';
    const w = newWorkflow(d, { id: cmd, name: 'Again', started: true });
    expect(w.steps[0]).toMatchObject({ command: `${cmd}-2`, outputs: [{ name: 'request' }] });
    expect(w.steps[1]).toMatchObject({ inputs: [{ name: 'request' }] });
  });

  it('a started one hands on its given input; command and hint are kept', () => {
    const w = newWorkflow(mini(), { id: 'main', name: 'Fix', started: true, command: 'fix', argumentHint: '<bug>', input: { name: 'bug_report', artifact: 'bug-report' } });
    expect(w.steps[0]).toEqual({ id: 'start', kind: 'trigger', on: 'manual', command: 'fix', argumentHint: '<bug>', outputs: [{ name: 'bug_report', artifact: 'bug-report' }] });
    expect(w.connections).toEqual([{ id: 'start-done', kind: 'handoff', from: { step: 'start', port: 'bug_report' }, to: { step: 'done', port: 'bug_report' } }]);
  });

  it('one that runs as a block: a called Trigger and an End in order, no ports unless given', () => {
    const d = padLike();
    expect(newWorkflow(d, { id: 'wave', name: 'Wave' })).toEqual({
      id: 'wave',
      name: 'Wave',
      description: '',
      steps: [
        { id: 'start', kind: 'trigger', on: 'called', outputs: [] },
        { id: 'done', kind: 'end', inputs: [] },
      ],
      connections: [{ id: 'start-done', kind: 'after', from: { step: 'start' }, to: { step: 'done' } }],
    });
    const w = newWorkflow(d, { id: 'wave', name: 'Wave', input: { name: 'plan', artifact: 'plan' } });
    expect(w.steps[0]).toMatchObject({ on: 'called', outputs: [{ name: 'plan', artifact: 'plan' }] });
    expect(w.connections[0]?.kind).toBe('after');
  });
});

describe('addWorkflow', () => {
  it('adds it under a unique id from the name; it is valid but for its missing step (F31, or F34 for a started one beside one that has steps)', () => {
    const d = padLike();
    expect(addWorkflow(d, { name: 'Build' })).toBe('build-2');
    expect(addWorkflow(d, { name: 'Hotfix', started: true })).toBe('hotfix');
    expect(addWorkflow(d, { name: 'X', id: 'x' })).toBe('x');
    const added = new Set(['build-2', 'hotfix', 'x']);
    const mine = validate(d).filter((e) => added.has(e.at.workflow ?? '') && ['F31', 'F34'].includes(e.rule));
    expect(mine.map((e) => [e.rule, e.level, e.at.workflow])).toEqual([
      ['F31', 'error', 'build-2'],
      ['F31', 'error', 'x'],
      ['F34', 'warning', 'hotfix'],
    ]);
  });
});
