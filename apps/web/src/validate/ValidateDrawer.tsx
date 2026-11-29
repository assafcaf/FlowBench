/** The Validate drawer: a bottom drawer over the canvas with the whole file's problems. */
import { useState } from 'react';
import { currentWorkflow, editor, useEditor } from '../store/editor';
import { Segmented } from '../ui/controls';
import { errorsOf, useDiagnostics, warningsOf } from './diagnostics';
import { ProblemList } from './ProblemList';

export function ValidateDrawer() {
  const diags = useDiagnostics();
  const wfId = useEditor(currentWorkflow);
  const [scope, setScope] = useState<'all' | 'here'>('all');
  const items = scope === 'all' ? diags : diags.filter((d) => d.at.workflow === wfId);
  const e = errorsOf(diags).length;
  const w = warningsOf(diags).length;
  return (
    <section className="fb-drawer" aria-label="Problems">
      <header>
        <h2>Problems</h2>
        <span className="x-sum">
          {e ? <span className="st-err">✗ {e} error{e > 1 ? 's' : ''}</span> : <span className="st-ok">✓ No errors</span>}
          {w ? <span className="st-warn">! {w} warning{w > 1 ? 's' : ''}</span> : null}
          <span className="x-note">{e ? 'Compile stays off until the errors are fixed.' : 'Warnings still compile.'}</span>
        </span>
        <Segmented
          small
          label="Which problems"
          value={scope}
          onChange={setScope}
          options={[
            { value: 'all', label: 'Whole file' },
            { value: 'here', label: 'This workflow' },
          ]}
        />
        <button type="button" className="fb-btn is-quiet is-small" onClick={() => editor().getState().setUi({ drawer: false })} aria-label="Close problems">
          ✕
        </button>
      </header>
      <div className="x-body">
        <ProblemList items={items} showWorkflow={scope === 'all'} />
      </div>
    </section>
  );
}
