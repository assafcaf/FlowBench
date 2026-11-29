/** "Add a block": the block kinds, opened from the left rail as a floating panel. A pick goes
 *  after the selected block, connected (or at the centre of the view); the main way to add is
 *  still the quick-add from a wire or N / "/". */
import { currentWorkflow, useEditor } from '../store/editor';
import { wfOf } from '../store/ops';
import { TypeIcon } from '../ui/Icon';
import { PALETTE, STEP } from '../ui/types';
import { addBlock } from './actions';
import { layoutStore } from '../shell/layout';

const HINT: Record<string, string> = {
  trigger: 'Where the flow starts',
  agent: 'A Library agent does a task',
  script: 'Runs a Library script',
  check: 'Exit code picks pass or fail',
  gate: 'A person decides',
  workflow: 'A workflow used as one block',
  end: 'Where the flow finishes',
};

export function Palette() {
  const doc = useEditor((s) => s.doc);
  const wfId = useEditor(currentWorkflow);
  const sel = useEditor((s) => s.ui.selection);
  const wf = wfOf(doc, wfId);
  const hasTrigger = !!wf?.steps.some((s) => s.kind === 'trigger');
  const after = sel?.kind === 'step' ? wf?.steps.find((s) => s.id === sel.id)?.name : undefined;
  return (
    <div className="fb-palette">
      <p className="x-where">{after ? <>Goes after <b>{after}</b>, connected</> : 'Goes in the middle of the view'}</p>
      {PALETTE.map((k) => {
        const one = k === 'trigger' && hasTrigger;
        return (
          <button
            key={k}
            type="button"
            className="x-item"
            disabled={one}
            onClick={() => {
              // The canvas gets its room back once the block is placed (the inspector names it).
              addBlock(k);
              layoutStore.getState().openLeft(null);
            }}
            title={one ? 'This workflow already starts at a Trigger: a workflow starts at one.' : `Add ${STEP[k].word}: ${HINT[k]}`}
          >
            <span className={`x-tile k-${k}`}>
              <TypeIcon kind={{ step: k }} size={16} />
            </span>
            <span className="x-t">
              <span className="x-word">{STEP[k].word}</span>
              <span className="x-h">{one ? 'Already has one' : HINT[k]}</span>
            </span>
          </button>
        );
      })}
      <p className="x-tip">
        Faster: drag from a port and let go on the canvas, or press <kbd>N</kbd>.
      </p>
    </div>
  );
}
