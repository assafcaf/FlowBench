/** W2 (expert review 2026-11-29): the canvas builds. New blocks get ports, a block arrives wired
 *  and typed from a wire, a block put on a wire splits it (a Gate also loops back), copy/paste
 *  and duplicate, the wire kind changes after drawing, and a long flow wraps into rows. */
import { asShown, nameNow } from '../../src/store/names';
import { validate } from '@flowbench/core';
import type { WorkflowFile } from '@flowbench/schema';
import { beforeEach, describe, expect, it } from 'vitest';
import { probeKind } from '../../src/canvas/connect';
import { estimatedSizes, layoutOverlaps } from '../../src/canvas/derive';
import { tidy } from '../../src/canvas/layout';
import { quickOptions } from '../../src/canvas/QuickAdd';
import { addConnectedStep, addStep, copySteps, defaultPorts, pasteSteps, spliceStep, wfOf } from '../../src/store/ops';
import { exampleDoc } from '../../src/store/persist';

let doc: WorkflowFile;
beforeEach(() => {
  doc = exampleDoc();
});

const wiresOf = (d: WorkflowFile, id: string) =>
  wfOf(d, 'ship')!.connections.filter((c) => c.from.step === id || c.to.step === id).map((c) => `${c.kind} ${c.from.step}.${c.from.port ?? ''}->${c.to.step}.${c.to.port ?? ''}`);

describe('new blocks can be wired at once', () => {
  it('gets default ports per kind, or the ports of another use of the same agent', () => {
    expect(defaultPorts('agent')).toEqual({ inputs: [{ name: 'in' }], outputs: [{ name: 'out' }] });
    expect(defaultPorts('gate')).toEqual({ inputs: [{ name: 'in' }] });
    const id = addStep(doc, 'ship', 'agent', { agent: 'planner' });
    const s = wfOf(doc, 'ship')!.steps.find((x) => x.id === id)!;
    expect(s.inputs?.map((p) => p.artifact)).toEqual(['spec']);
  });

  it('a block added from a wire arrives connected, its input named and typed after it', () => {
    const { id, connections } = addConnectedStep(doc, 'ship', 'gate', { from: { step: 'summarize', port: 'summary', artifact: 'summary' } });
    expect(connections).toHaveLength(1);
    const g = wfOf(doc, 'ship')!.steps.find((x) => x.id === id)!;
    expect(g.inputs).toEqual([{ name: 'summary', artifact: 'summary' }]);
    expect(wiresOf(doc, id)).toEqual([`handoff summarize.summary->${id}.summary`]);
  });

  it('a Gate put on a wire splits it and sends reject back as a loop of 3 tries', () => {
    const r = spliceStep(doc, 'ship', 'r6', 'gate');
    expect(r?.loopTo).toBe('plan');
    const id = r!.id;
    expect(wiresOf(doc, id).sort()).toEqual([`handoff ${id}.approve->build.tasks`, `handoff plan.tasks->${id}.tasks`, `loop ${id}.reject->plan.spec`].sort());
    expect(wfOf(doc, 'ship')!.connections.some((c) => c.id === 'r6')).toBe(false);
    // Plan also sends "plan" to Build on r5, around the new gate: core reports exactly that bypass (F21).
    expect(validate(doc).filter((d) => d.level === 'error').map((d) => [d.rule, d.at.connection])).toEqual([['F21', 'r5']]);
  });

  it('paste gives new ids and names, keeps inner wires, leaves out a second Trigger', () => {
    const ship = wfOf(doc, 'ship')!;
    const clip = copySteps(ship, ['start', 'spec', 'approve-spec'], ship.layout!.positions);
    expect(clip.connections.map((c) => c.id).sort()).toEqual(['r1', 'r2', 'r4']);
    const r = pasteSteps(doc, 'ship', clip, { x: 0, y: 600 });
    expect(r.skipped).toEqual(['Ship']);
    expect(r.ids).toHaveLength(2);
    const names = r.ids.map((id) => nameNow(doc, 'ship', id));
    expect(names).toEqual(['Write spec 2', 'Approve spec 2']);
    expect(ship.connections.filter((c) => r.ids.includes(c.from.step) && r.ids.includes(c.to.step)).map((c) => c.kind).sort()).toEqual(['handoff', 'loop']);
  });
});

describe('the wire kind is a property of the wire', () => {
  it('a hand-off can become a dispatch; a loop back from a decision stays a loop', () => {
    const ship = wfOf(doc, 'ship')!;
    expect(probeKind(doc, 'ship', ship.connections.find((c) => c.id === 'r5')!, 'dispatch').ok).toBe(true);
    expect(probeKind(doc, 'ship', ship.connections.find((c) => c.id === 'r9')!, 'handoff').ok).toBe(false);
  });
});

describe('quick-add lists what fits the wire first', () => {
  it('agents whose blocks take the artifact come first; no Trigger after a wire', () => {
    const opts = quickOptions(doc, 'ship', { from: { step: 'approve-spec', port: 'approve', artifact: 'spec' } });
    expect(opts[0]).toMatchObject({ label: 'planner', group: 'Takes spec' });
    expect(opts.some((o) => o.kind === 'trigger')).toBe(false);
    expect(opts.find((o) => o.label === 'spec-writer')?.fits).toBe(false);
  });
});

describe('Tidy up never wraps', () => {
  it('ignores the frame: one row, no overlaps, loops stay over their row', () => {
    const ship = wfOf(asShown(doc), 'ship')!;
    const pos = tidy(ship, estimatedSizes(ship), { width: 820, height: 700 });
    expect(layoutOverlaps(ship, pos)).toBe(false);
    expect(Math.max(...Object.values(pos).map((p) => p.x))).toBeGreaterThan(820);
    for (const c of ship.connections.filter((x) => x.kind === 'loop')) expect(Math.abs(pos[c.from.step]!.y - pos[c.to.step]!.y)).toBeLessThan(150);
  });
});

describe('one insert: a block on a wire keeps its own ports (round 4)', () => {
  it('an agent put on Start → Done gives its own output to Done; a Gate after it approves that output', async () => {
    const { spliceOwn } = await import('../../src/canvas/actions');
    const { connectionArtifact } = await import('../../src/store/ops');
    const d = structuredClone(doc);
    d.workflows.push({
      id: 'triage',
      name: 'Triage',
      description: '',
      steps: [
        { id: 'start', kind: 'trigger', name: 'Start', on: 'manual', command: 'triage', outputs: [{ name: 'request', artifact: 'request' }] },
        { id: 'done', kind: 'end', name: 'Done', inputs: [{ name: 'request', artifact: 'request' }] },
      ],
      connections: [{ id: 'c1', kind: 'handoff', from: { step: 'start', port: 'request' }, to: { step: 'done', port: 'request' } }],
    });
    const wf = wfOf(d, 'triage')!;
    const r = spliceOwn(d, 'triage', wf.connections[0]!, 'agent', { agent: 'spec-writer' })!;
    const into = wf.connections.find((c) => c.to.step === 'done')!;
    expect(into.from).toEqual({ step: r.id, port: 'spec' });
    expect(connectionArtifact(d, wf, into)).toBe('spec');
    expect(wf.steps.find((s) => s.id === 'done')!.inputs!.map((p) => p.name)).toEqual(['spec']);
    // no pass-through: the agent gives only what it makes
    expect(wf.steps.find((s) => s.id === r.id)!.outputs!.map((p) => p.artifact)).toEqual(['spec']);
    const g = spliceStep(d, 'triage', into.id, 'gate')!;
    const toGate = wf.connections.find((c) => c.to.step === g.id && c.kind !== 'loop')!;
    expect(connectionArtifact(d, wf, toGate)).toBe('spec');
    expect(g.loopTo).toBe(r.id);
    // a new agent step says what it does before it can run (F32)
    expect(validate(d).filter((x) => x.level === 'error' && x.at.workflow === 'triage').map((x) => x.rule)).toEqual(['F32']);
    const added = wf.steps.find((s) => s.id === r.id);
    if (added?.kind === 'agent') added.task = 'Write the spec.';
    expect(validate(d).filter((x) => x.level === 'error' && x.at.workflow === 'triage')).toEqual([]);
  });
});
