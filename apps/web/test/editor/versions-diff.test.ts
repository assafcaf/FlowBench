/** Versions: the diff a version page draws (blocks and connections added, removed, changed; the
 *  fields that changed; Library entries; settings). */
import { describe, expect, it } from 'vitest';
import { exampleDoc } from '../../src/store/persist';
import { blockSummary, brief, diffDocs } from '../../src/versions/diff';

describe('version diff', () => {
  it('marks every block and connection, and lists the changed fields in plain words', () => {
    const a = exampleDoc();
    const b = structuredClone(a);
    const w = b.workflows.find((x) => x.id === b.root)!;
    const agent = w.steps.find((s) => s.kind === 'agent')!;
    if (agent.kind === 'agent') agent.task = 'A new task';
    const gate = w.steps.find((s) => s.kind === 'gate')!;
    w.steps = w.steps.filter((s) => s.id !== gate.id);
    const gone = w.connections.filter((c) => c.from.step === gate.id || c.to.step === gate.id).map((c) => c.id);
    w.connections = w.connections.filter((c) => !gone.includes(c.id));
    w.steps.push({ id: 'notify', kind: 'end', name: 'Notify', inputs: [] });
    b.library.rules.push({ ...b.library.rules[0]!, name: 'small-prs', text: 'Keep changes small.' });
    b.harness.version = '0.1.1';

    const d = diffDocs(a, b);
    const wd = d.workflows.find((x) => x.id === b.root)!;
    expect(wd.mark).toBe('changed');
    const mark = (id: string) => wd.blocks.find((x) => x.id === id)?.mark;
    expect(mark(agent.id)).toBe('changed');
    expect(mark(gate.id)).toBe('removed');
    expect(mark('notify')).toBe('added');
    expect(wd.blocks.find((x) => x.id === agent.id)!.fields).toEqual([{ field: 'Task', from: expect.any(String), to: 'A new task' }]);
    for (const id of gone) expect(wd.wires.get(id)).toBe('removed');
    // the picture keeps the removed block, so it can be drawn struck out
    expect(wd.merged.steps.some((s) => s.id === gate.id)).toBe(true);
    expect(blockSummary(wd)).toContain('Blocks: 1 added, 1 removed, 1 changed');
    expect(d.library).toEqual([{ kind: 'rule', name: 'small-prs', mark: 'added', fields: [] }]);
    expect(d.settings).toEqual([{ field: 'Harness version', from: '0.1.0', to: '0.1.1' }]);
    // the harness version alone is not a change; blocks, wires and the rule are
    expect(d.count).toBe(3 + gone.length + 1);
    expect(d.workflows.filter((x) => x.mark === 'same').length).toBe(a.workflows.length - 1);
  });

  it('names a block keeping its session between tries in plain words (ADR-0063)', () => {
    const a = exampleDoc();
    const b = structuredClone(a);
    const agent = b.workflows.find((x) => x.id === b.root)!.steps.find((s) => s.kind === 'agent')!;
    if (agent.kind === 'agent') agent.session = 'keep';
    const wd = diffDocs(a, b).workflows.find((x) => x.id === b.root)!;
    expect(wd.blocks.find((x) => x.id === agent.id)!.fields.map((f) => f.field)).toEqual(['Each try']);
  });

  it('says values briefly', () => {
    expect(brief(undefined)).toBe('—');
    expect(brief(['a', 'b'])).toBe('a, b');
    expect(brief('x'.repeat(80))).toHaveLength(58);
  });
});
