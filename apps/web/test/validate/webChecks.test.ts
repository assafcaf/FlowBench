/** Web-side checks beside core validate(): a gate another output goes around, Trigger → End while
 *  other blocks exist, an agent with no role prompt, and Codex permission loss in the same count. */
import type { Connection, WorkflowFile } from '@flowbench/schema';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { check, todosOf, warningsOf } from '../../src/validate/diagnostics';
import { webChecks } from '../../src/validate/webChecks';

const root = join(__dirname, '..', '..', '..', '..');
const fixture = () => JSON.parse(readFileSync(join(root, 'fixtures', 'pad-like', 'workflow.json'), 'utf8')) as WorkflowFile;
const ship = (doc: WorkflowFile) => doc.workflows.find((w) => w.id === doc.root)!;
const rule = (doc: WorkflowFile, r: string) => webChecks(doc).filter((d) => d.rule === r);

describe('web checks', () => {
  it('the example: only its real bypass of Approve change (tests and the summary reach Done unapproved)', () => {
    const doc = fixture();
    const ds = webChecks(doc);
    expect(ds.map((d) => d.rule)).toEqual(['W1']);
    expect(ds[0]!.at).toEqual({ workflow: 'ship', connection: 'r7' });
    expect(ds[0]!.message).toBe('Gate "Approve change" is skipped: "Build" also sends "change" to "Summarize change" and "tests" to "Done" around it, so they reach "Done" unapproved. Pass them through "Approve change", or remove those connections.');
    expect(check(doc).filter((d) => d.level === 'error')).toEqual([]);
  });

  it('W1: a gate on "plan" while "tasks" goes straight to Build', () => {
    const doc = fixture();
    const w = ship(doc);
    w.steps.push({ id: 'approve-plan', kind: 'gate', name: 'Approve plan', question: 'Is the plan right?', inputs: [{ name: 'plan', artifact: 'plan' }], outputs: [{ name: 'approve', artifact: 'plan' }, { name: 'reject', artifact: 'plan' }] } as never);
    const r5 = w.connections.find((c) => c.id === 'r5')!;
    r5.to = { step: 'approve-plan', port: 'plan' };
    w.connections.push({ id: 'g1', kind: 'handoff', from: { step: 'approve-plan', port: 'approve' }, to: { step: 'build', port: 'plan' } } as Connection);
    const w1 = rule(doc, 'W1').filter((d) => d.message.includes('Approve plan'));
    expect(w1).toHaveLength(1);
    expect(w1[0]!.at.connection).toBe('r6');
    expect(w1[0]!.message).toBe('Gate "Approve plan" is skipped: "Plan" also sends "tasks" to "Build" around it, so it reaches "Build" unapproved. Pass it through "Approve plan", or remove that connection.');
  });

  it('W1 ignores order-only, message and loop connections', () => {
    const doc = fixture();
    const w = ship(doc);
    w.connections = w.connections.filter((c) => c.id !== 'r7' && c.id !== 'r12');
    w.connections.push({ id: 'x1', kind: 'after', from: { step: 'build' }, to: { step: 'done' } } as Connection);
    expect(rule(doc, 'W1')).toEqual([]);
  });

  it('W2: Trigger → End while other blocks exist, and not for a new Trigger + End workflow', () => {
    const doc = fixture();
    const w = ship(doc);
    w.connections.push({ id: 'x2', kind: 'handoff', from: { step: 'start', port: 'request' }, to: { step: 'done', port: 'change' } } as Connection);
    const w2 = rule(doc, 'W2');
    expect(w2).toEqual([{ rule: 'W2', level: 'warning', message: '"Ship" goes straight to "Done", so a run can finish without the other blocks. Remove this connection, or put the blocks between them.', at: { workflow: 'ship', connection: 'x2' } }]);
    w.steps = w.steps.filter((s) => s.kind === 'trigger' || s.kind === 'end');
    w.connections = w.connections.filter((c) => c.id === 'x2');
    expect(rule(doc, 'W2')).toEqual([]);
  });

  it('W3: an agent with an empty role prompt, used by a block, warns once and is no longer a "to do"', () => {
    const doc = fixture();
    doc.library.agents.find((a) => a.name === 'planner')!.system = '  ';
    const w3 = rule(doc, 'W3');
    expect(w3).toHaveLength(1);
    expect(w3[0]!.at).toEqual({ workflow: 'ship', step: 'plan', entity: { kind: 'agent', name: 'planner' } });
    expect(w3[0]!.message).toBe('Agent "planner" has no role prompt, so "Plan" runs with only the task. Write its role prompt in the Library.');
    expect(todosOf(doc).some((t) => t.agent === 'planner')).toBe(false);
  });

  it('W3 leaves an unused agent with no prompt as a "to do"', () => {
    const doc = fixture();
    doc.library.agents.push({ name: 'new-agent', system: '' } as never);
    expect(rule(doc, 'W3')).toEqual([]);
    expect(todosOf(doc).some((t) => t.agent === 'new-agent')).toBe(true);
  });

  it('target permission loss: with Codex on, one warning per agent that gains Edit and Bash, in the same count', () => {
    const doc = fixture();
    const before = warningsOf(check(doc)).length;
    doc.harness.targets = [{ id: 'claude' }, { id: 'codex' }];
    const ds = check(doc);
    const t3 = ds.filter((d) => d.rule === 'T3');
    expect(t3.map((d) => d.at.entity?.name).sort()).toEqual(['planner', 'spec-writer']);
    expect(t3.every((d) => d.level === 'warning' && /Edit, Bash/.test(d.message))).toBe(true);
    expect(warningsOf(ds).length).toBeGreaterThan(before);
  });
});
