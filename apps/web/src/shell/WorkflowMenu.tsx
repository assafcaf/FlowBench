/**
 * The workflow page's ⋯ beside Edit (assaf 2026-12-03: delete a workflow from its own page, along
 * with edit and update). Delete asks first, then works like every change: it goes into the draft
 * (opening one), Undo brings the workflow back, and saved versions keep it until the next save.
 * A workflow that runs as a block, or the only one people can start, says why it can't go.
 */
import { useState } from 'react';
import { editor, currentWorkflow, useEditor } from '../store/editor';
import { cannotDeleteWorkflow, removeWorkflow, wfOf } from '../store/ops';
import { href } from '../store/route';
import { Dialog } from '../runs/FileViewer';
import { Button } from '../ui/controls';
import { editThen } from '../ui/editGate';
import { Menu } from '../ui/Menu';

export function WorkflowMenu() {
  const doc = useEditor((s) => s.doc);
  const id = useEditor(currentWorkflow);
  const [asking, setAsking] = useState(false);
  const wf = wfOf(doc, id);
  if (!wf) return null;
  const why = cannotDeleteWorkflow(doc, id);
  const del = () => {
    setAsking(false);
    const name = wf.name;
    editThen(() => {
      const st = editor().getState();
      st.edit((d) => removeWorkflow(d, id));
      location.hash = href({ screen: 'home' });
      st.toast(`Deleted ${name}`, true);
    });
  };
  return (
    <>
      <Menu label={`${wf.name}: more`} items={[{ label: 'Delete workflow…', danger: true, disabled: !!why, ...(why ? { title: why } : {}), run: () => setAsking(true) }]} />
      {asking ? (
        <Dialog
          title={`Delete ${wf.name}?`}
          onClose={() => setAsking(false)}
          actions={
            <>
              <Button onClick={() => setAsking(false)}>Cancel</Button>
              <Button kind="danger" onClick={del}>
                Delete workflow
              </Button>
            </>
          }
        >
          <p className="x-quiet">It leaves the draft. Saved versions and past runs keep it; Undo brings it back.</p>
        </Dialog>
      ) : null}
    </>
  );
}
