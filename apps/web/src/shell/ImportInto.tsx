/**
 * The confirm step of "Import workflow into this project" (authoring QA 9). It says what joins the
 * project and asks, for each name both files use for different content, which one the imported
 * blocks use: the one here, or theirs under a free name. Import stays off until each is answered.
 */
import { useMemo, useState } from 'react';
import { clashKey, importClashes, importRefusal, uniqueName, entitiesOf, type ClashChoice } from '@flowbench/core';
import type { WorkflowFile } from '@flowbench/schema';
import { Dialog } from '../runs/FileViewer';
import { Button } from '../ui/controls';
import { editThen } from '../ui/editGate';
import { editor, useEditor } from '../store/editor';
import { applyImport, importSaid } from '../store/importInto';

const KIND_WORD = { agent: 'agent', skill: 'skill', rule: 'rule', artifact: 'artifact type', script: 'script', plugin: 'plugin', param: 'parameter' } as const;

export function ImportInto({ incoming, file, onClose }: { incoming: WorkflowFile; file: string; onClose: () => void }) {
  const here = useEditor((s) => s.doc);
  const clashes = useMemo(() => importClashes(here, incoming), [here, incoming]);
  // Each clash starts on "Keep the one here" (QA phase 6): importing changes nothing of yours unless you pick theirs.
  const [choices, setChoices] = useState<ReadonlyMap<string, ClashChoice>>(() => new Map(clashes.map((c) => [clashKey(c), 'mine'])));
  const refused = importRefusal(clashes, choices);
  const freeName = (kind: Exclude<(typeof clashes)[number]['kind'], 'param'>, name: string) => uniqueName(name, [...entitiesOf(here, kind), ...entitiesOf(incoming, kind)].map((e) => e.name));
  const go = () => {
    onClose();
    editThen(() => {
      const r = applyImport(incoming, choices);
      if (!r) return;
      const st = editor().getState();
      st.navigate({ screen: 'workflow', workflow: r.root });
      st.toast(importSaid(r, file));
    });
  };
  const n = incoming.workflows.length;
  return (
    <Dialog
      title={`Import ${file} into this project`}
      onClose={onClose}
      actions={
        <>
          <Button kind="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button kind="primary" disabled={refused !== undefined} title={refused} onClick={go}>
            Import
          </Button>
        </>
      }
    >
      <p>
        {n} workflow{n === 1 ? '' : 's'} join{n === 1 ? 's' : ''} this project as a draft change. Library entries that are the same here are used as they are; new ones are added.
      </p>
      {clashes.length ? (
        <fieldset className="fb-clashes">
          <legend>Both have these names, with different content. Which should the imported blocks use?</legend>
          {clashes.map((c) => {
            const k = clashKey(c);
            const set = (v: ClashChoice) => setChoices((m) => new Map(m).set(k, v));
            return (
              <div key={k} className="x-clash" role="radiogroup" aria-label={`The ${KIND_WORD[c.kind]} ${c.name}`}>
                <span className="x-n">
                  The {KIND_WORD[c.kind]} <code>{c.name}</code>
                </span>
                <label>
                  <input type="radio" name={k} checked={choices.get(k) === 'mine'} onChange={() => set('mine')} /> Keep the one here
                </label>
                {c.kind === 'param' ? null : (
                  <label>
                    <input type="radio" name={k} checked={choices.get(k) === 'rename'} onChange={() => set('rename')} /> Add theirs as <code>{freeName(c.kind, c.name)}</code>
                  </label>
                )}
              </div>
            );
          })}
        </fieldset>
      ) : null}
    </Dialog>
  );
}
