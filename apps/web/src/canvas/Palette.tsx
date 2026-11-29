/** Left panel of the canvas: the block palette and the Outline (every block, problems first). */
import { useMemo } from 'react';
import { currentWorkflow, editor, useEditor } from '../store/editor';
import { wfOf } from '../store/ops';
import { Segmented } from '../ui/controls';
import { PALETTE, STEP } from '../ui/types';
import { useDiagnostics } from '../validate/diagnostics';
import { addBlock } from './actions';

const HINT: Record<string, string> = {
  trigger: 'Where the flow starts',
  agent: 'A Library agent does a task',
  script: 'Runs a Library script',
  check: 'A script whose exit code picks pass or fail',
  gate: 'A person decides',
  workflow: 'Another workflow as one block',
  end: 'Where the flow finishes',
};

export function LeftPanel() {
  const tab = useEditor((s) => s.ui.leftTab);
  return (
    <aside className="fb-left" aria-label="Blocks">
      <div className="x-tabs">
        <Segmented
          label="Left panel"
          value={tab}
          onChange={(v) => editor().getState().setUi({ leftTab: v })}
          options={[
            { value: 'blocks', label: 'Blocks' },
            { value: 'outline', label: 'Outline' },
          ]}
        />
      </div>
      {tab === 'blocks' ? <Palette /> : <Outline />}
    </aside>
  );
}

function Palette() {
  const editing = useEditor((s) => !!s.draft);
  return (
    <div className="fb-palette">
      {editing ? null : <p className="fb-note">Press ✎ Edit at the top to add blocks.</p>}
      {PALETTE.map((k) => (
        <button key={k} type="button" className="x-item" disabled={!editing} onClick={() => addBlock(k)} title={`Add ${STEP[k].word}: ${HINT[k]}`}>
          <span className="x-g" style={{ color: STEP[k].hue }} aria-hidden>
            {STEP[k].glyph}
          </span>
          <span className="x-t">
            <span className="x-word">{STEP[k].word}</span>
            <span className="x-h">{HINT[k]}</span>
          </span>
        </button>
      ))}
      <p className="x-tip">Drag from an output port to an input port to connect. Pick the kind under Draw first.</p>
    </div>
  );
}

function Outline() {
  const doc = useEditor((s) => s.doc);
  const wfId = useEditor(currentWorkflow);
  const sel = useEditor((s) => s.ui.selection);
  const diags = useDiagnostics();
  const wf = wfOf(doc, wfId);
  const rows = useMemo(() => {
    const steps = wf?.steps ?? [];
    return steps
      .map((s, i) => {
        const mine = diags.filter((d) => d.at.workflow === wfId && d.at.step === s.id);
        return { s, i, e: mine.filter((d) => d.level === 'error').length, w: mine.filter((d) => d.level === 'warning').length };
      })
      .sort((a, b) => b.e - a.e || b.w - a.w || a.i - b.i);
  }, [wf, diags, wfId]);
  return (
    <ul className="fb-outline">
      {rows.map(({ s, e, w }) => (
        <li key={s.id}>
          <button type="button" className={sel?.kind === 'step' && sel.id === s.id ? 'is-on' : ''} onClick={() => editor().getState().goToStep(wfId, s.id)}>
            <span className="x-g" style={{ color: STEP[s.kind].hue }} aria-hidden>
              {STEP[s.kind].glyph}
            </span>
            <span className="x-t">{s.name}</span>
            {e ? <span className="x-b is-err">✗ {e}</span> : w ? <span className="x-b is-warn">! {w}</span> : null}
          </button>
        </li>
      ))}
    </ul>
  );
}
