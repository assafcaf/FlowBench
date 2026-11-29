/** Left panel of the canvas: the block palette and the Outline (every block, problems first). */
import { currentWorkflow, editor, useEditor } from '../store/editor';
import { wfOf } from '../store/ops';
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
  workflow: 'A workflow used as one block',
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
  const doc = useEditor((s) => s.doc);
  const wfId = useEditor(currentWorkflow);
  const hasTrigger = !!wfOf(doc, wfId)?.steps.some((s) => s.kind === 'trigger');
  return (
    <div className="fb-palette">
      {PALETTE.map((k) => {
        const one = k === 'trigger' && hasTrigger;
        return (
          <button
            key={k}
            type="button"
            className="x-item"
            disabled={one}
            onClick={() => addBlock(k)}
            title={one ? 'This workflow already starts at a Trigger: a workflow starts at one.' : `Add ${STEP[k].word}: ${HINT[k]}. It goes after the selected block, connected.`}
          >
            <span className="x-g" style={{ color: STEP[k].hue }} aria-hidden>
              {STEP[k].glyph}
            </span>
            <span className="x-t">
              <span className="x-word">{k === 'workflow' ? 'Sub-workflow' : STEP[k].word}</span>
              <span className="x-h">{one ? 'Already has one' : HINT[k]}</span>
            </span>
          </button>
        );
      })}
      <p className="x-tip">Drag from a port to connect. Let go on empty canvas to add a block there. Right-click for more.</p>
    </div>
  );
}
