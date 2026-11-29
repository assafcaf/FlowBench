/** "Move to its own workflow" (C26): a second Trigger and what only it reaches become their own started workflow, through the draft. */
import { validate } from '@flowbench/core';
import type { WorkflowFile } from '@flowbench/schema';
import { describe, expect, it } from 'vitest';
import { createEditor, installEditor } from '../../src/store/editor';
import { splitTriggers, summaryText } from '../../src/store/split';
import { applyFix, fixLabel } from '../../src/validate/fixes';
import { exampleDoc } from '../../src/store/persist';

/** The example's main workflow with a second flow: Trigger "Setup" (/setup) → End "Ready". */
function twoFlows(): WorkflowFile {
  const d = structuredClone(exampleDoc());
  const wf = d.workflows.find((w) => w.id === d.root)!;
  wf.steps.push({ id: 'setup', kind: 'trigger', name: 'Setup', on: 'manual', command: 'setup', outputs: [] }, { id: 'ready', kind: 'end', name: 'Ready', inputs: [] });
  wf.connections.push({ id: 'setup-ready', kind: 'after', from: { step: 'setup' }, to: { step: 'ready' } });
  return d;
}

describe('one Trigger per workflow', () => {
  it('C26 offers "Move to its own workflow"', () => {
    const c26 = validate(twoFlows()).find((x) => x.rule === 'C26');
    expect(c26?.fix?.action).toBe('split-workflow');
    expect(fixLabel(c26!)).toBe('Move to its own workflow');
  });

  it('splits the extra Trigger out; both commands stay and it validates', () => {
    const d = twoFlows();
    const { doc, summary } = splitTriggers(d, d.root);
    expect(summary.workflows).toEqual([{ id: 'setup', name: 'Setup', command: 'setup', moved: 2 }]);
    const root = doc.workflows.find((w) => w.id === doc.root)!;
    expect(root.steps.filter((s) => s.kind === 'trigger')).toHaveLength(1);
    const setup = doc.workflows.find((w) => w.id === 'setup')!;
    expect(setup.steps.map((s) => s.id)).toEqual(['setup', 'ready']);
    expect(validate(doc).filter((x) => x.rule === 'C26')).toEqual([]);
    expect(summaryText(summary, 'Spec to tested change')).toMatch(/^Moved into its own workflow: "Setup" \(\/setup\), 2 blocks\./);
    expect(d.workflows).toHaveLength(exampleDoc().workflows.length); // the input is untouched
  });

  it('the fix opens the draft, splits, and Undo takes it back', () => {
    const ed = createEditor(twoFlows(), { requireDraft: true });
    installEditor(ed);
    const c26 = validate(ed.getState().doc).find((x) => x.rule === 'C26')!;
    applyFix(c26);
    const st = ed.getState();
    expect(st.draft).not.toBeNull();
    expect(st.doc.workflows.some((w) => w.id === 'setup')).toBe(true);
    expect(st.ui.toast?.text).toMatch(/Moved into its own workflow/);
    st.undo();
    expect(ed.getState().doc.workflows.some((w) => w.id === 'setup')).toBe(false);
  });
});
