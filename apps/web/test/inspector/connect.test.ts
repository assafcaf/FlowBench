/** W3: connect without a drag (Outline / inspector), kind switch after drawing, loop type note. */
import { validate } from '@flowbench/core';
import type { WorkflowFile } from '@flowbench/schema';
import { beforeEach, describe, expect, it } from 'vitest';
import { applyConnect, applyKind, kindOptions, loopTypeNote, pairOptions, switchOptions } from '../../src/inspector/connect';
import { addStep, wfOf } from '../../src/store/ops';
import { exampleDoc } from '../../src/store/persist';

let doc: WorkflowFile;
beforeEach(() => {
  doc = exampleDoc();
});

const errorsOn = (d: WorkflowFile, step: string) => validate(d).filter((x) => x.level === 'error' && x.at.step === step);

describe('connect from the keyboard', () => {
  it('a new Agent step with no ports gets a matching input on the way, and its error clears', () => {
    const id = addStep(doc, 'ship', 'agent', { agent: 'spec-writer' });
    // addStep now gives default ports; this test is about a block that has none.
    const blank = wfOf(doc, 'ship')!.steps.find((s) => s.id === id)!;
    blank.inputs = [];
    blank.outputs = [];
    if (blank.kind === 'agent') blank.task = 'Do the work.';
    const origin = { step: id, dir: 'in' as const };
    const pairs = pairOptions(doc, 'ship', origin, 'spec');
    const ok = pairs.find((p) => p.ok && p.newPort);
    expect(ok?.newPort).toMatchObject({ side: 'to', artifact: 'spec' });
    const kinds = kindOptions(doc, 'ship', origin, 'spec', ok);
    expect(kinds.find((k) => k.kind === 'handoff')?.ok).toBe(true);
    const r = applyConnect(doc, 'ship', origin, 'spec', ok, 'handoff');
    expect('id' in r).toBe(true);
    expect(wfOf(doc, 'ship')!.steps.find((s) => s.id === id)!.inputs).toEqual([{ name: 'spec', artifact: 'spec' }]);
    expect(errorsOn(doc, id)).toHaveLength(0);
  });

  it('a refused pair says why, in core words', () => {
    const pairs = pairOptions(doc, 'ship', { step: 'approve-spec', port: 'approve', dir: 'out' }, 'spec');
    expect(pairs.length).toBeGreaterThan(0);
    for (const p of pairs.filter((x) => !x.ok)) expect(p.reason).toBeTruthy();
  });

  it('the kind of an existing connection switches, and a forward wire cannot become a loop', () => {
    const w = wfOf(doc, 'ship')!;
    const c = w.connections.find((x) => x.kind === 'handoff' && x.from.step === 'spec')!;
    const opts = switchOptions(doc, 'ship', c);
    expect(opts.find((o) => o.kind === 'loop')?.ok).toBe(false);
    expect(opts.find((o) => o.kind === 'after')?.ok).toBe(true);
    applyKind(doc, 'ship', c.id, 'after');
    const after = wfOf(doc, 'ship')!.connections.find((x) => x.id === c.id)!;
    expect(after.kind).toBe('after');
    expect(after.from.port).toBeUndefined();
  });

  it('a loop that feeds another type back gets the hand-off type sentence', () => {
    const w = wfOf(doc, 'ship')!;
    const loop = w.connections.find((x) => x.id === 'r4')!; // reject (spec) back into "request" (request)
    expect(loopTypeNote(doc, 'ship', loop)).toBe('"Approve spec" sends a spec into "request" of "Write spec", which takes a request.');
  });
});
