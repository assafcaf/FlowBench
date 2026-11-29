/** Left panel of the canvas: the block palette and the Outline (every block, problems first). */
import { editor, useEditor } from '../store/editor';
import { Segmented } from '../ui/controls';
import { PALETTE, STEP } from '../ui/types';
import { addBlock } from './actions';
import { Outline } from './Outline';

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
