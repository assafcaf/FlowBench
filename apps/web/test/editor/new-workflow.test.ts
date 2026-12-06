/** A new workflow is made in its final shape by core's newWorkflow (no canvas rewrite after the
 *  fact), and the store's own after-change duties (watch.ts) work without a canvas. */
import { validate } from '@flowbench/core';
import { describe, expect, it } from 'vitest';
import { createEditor, installEditor } from '../../src/store/editor';
import { addWorkflow, wfOf } from '../../src/store/ops';
import { exampleDoc } from '../../src/store/persist';
import { blankProject } from '../../src/store/projects';
import { publishShown } from '../../src/store/watch';

describe('a new workflow', () => {
  it('people start: Trigger → End joined by a hand-off of the request, laid out', () => {
    const d = exampleDoc();
    const id = addWorkflow(d, 'Hotfix', true);
    const w = wfOf(d, id)!;
    expect(w.connections).toEqual([{ id: 'start-done', kind: 'handoff', from: { step: 'start', port: 'request' }, to: { step: 'done', port: 'request' } }]);
    expect(w.steps.map((s) => [s.kind, 'outputs' in s ? s.outputs : s.inputs])).toEqual([
      ['trigger', [{ name: 'request', artifact: 'request' }]],
      ['end', [{ name: 'request', artifact: 'request' }]],
    ]);
    expect(w.layout).toEqual({ positions: { start: { x: 0, y: 0 }, done: { x: 320, y: 0 } } });
  });

  it('runs as a block: a called Trigger and an End joined by an After', () => {
    const d = exampleDoc();
    const w = wfOf(d, addWorkflow(d, 'Wave'))!;
    expect(w.connections.map((c) => c.kind)).toEqual(['after']);
    expect(w.steps[0]).toMatchObject({ kind: 'trigger', on: 'called', outputs: [] });
  });

  it('a blank project starts with the same shape, and is valid but for its missing step (F31)', () => {
    const p = blankProject('My project');
    expect(p.workflows[0]!.connections.map((c) => c.kind)).toEqual(['handoff']);
    expect(p.workflows[0]!.steps[0]).toMatchObject({ on: 'manual', command: 'my-project' });
    expect(validate(p).filter((x) => x.level === 'error').map((x) => x.rule)).toEqual(['F31']);
  });
});

describe('the store after a change', () => {
  it('an Undo toast is done once its edit is undone', () => {
    const ed = createEditor(exampleDoc());
    installEditor(ed);
    ed.getState().startDraft();
    ed.getState().edit((d) => void (d.harness.description = 'x'));
    ed.getState().toast('Changed.', true);
    expect(ed.getState().ui.toast?.undo).toBe(true);
    ed.getState().undo();
    expect(ed.getState().ui.toast).toBeNull();
  });

  it('freezes what the canvas shows into the draft on the first edit', () => {
    const doc = exampleDoc();
    const root = wfOf(doc, doc.root)!;
    delete root.layout;
    const ed = createEditor(doc);
    installEditor(ed);
    const shown = Object.fromEntries(root.steps.map((s, i) => [s.id, { x: i * 200, y: 0 }]));
    publishShown(doc.root, shown, () => false);
    ed.getState().startDraft();
    ed.getState().edit((d) => void (d.harness.description = 'x'));
    expect(wfOf(ed.getState().doc, doc.root)!.layout?.positions).toEqual(shown);
  });
});
