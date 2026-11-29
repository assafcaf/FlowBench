/** Right panel (340 px): the selected block or wire, else the workflow. Tabs Details | Problems. */
import { currentWorkflow, editor, useEditor } from '../store/editor';
import { wfOf } from '../store/ops';
import { Segmented } from '../ui/controls';
import { STEP, WIRE } from '../ui/types';
import { forConnection, forStep, useDiagnostics } from '../validate/diagnostics';
import { ProblemList } from '../validate/ProblemList';
import { deleteSelection } from '../canvas/actions';
import { ConnectionDetails } from './ConnectionDetails';
import { StepDetails } from './StepDetails';
import { WorkflowDetails } from './WorkflowDetails';

export function Inspector() {
  const doc = useEditor((s) => s.doc);
  const wfId = useEditor(currentWorkflow);
  const sel = useEditor((s) => s.ui.selection);
  const tab = useEditor((s) => s.ui.inspectorTab);
  const editing = useEditor((s) => !!s.draft);
  const diags = useDiagnostics();
  const wf = wfOf(doc, wfId);
  const step = sel?.kind === 'step' ? wf?.steps.find((s) => s.id === sel.id) : undefined;
  const conn = sel?.kind === 'connection' ? wf?.connections.find((c) => c.id === sel.id) : undefined;
  const conns = new Set(wf?.connections.filter((c) => step && (c.from.step === step.id || c.to.step === step.id)).map((c) => c.id));
  const probs = step ? forStep(diags, wfId, step.id, conns) : conn ? forConnection(diags, wfId, conn.id) : diags.filter((d) => d.at.workflow === wfId || d.at.workflow === undefined);
  const nErr = probs.filter((d) => d.level === 'error').length;
  const k = step ? STEP[step.kind] : undefined;

  return (
    <aside className="fb-inspector" aria-label="Inspector">
      <header>
        <div className="x-kind">
          {k ? (
            <>
              <span className="x-g" style={{ color: k.hue }} aria-hidden>
                {k.glyph}
              </span>
              {k.word}
            </>
          ) : conn ? (
            <>{WIRE[conn.kind].word} connection</>
          ) : (
            <>Workflow</>
          )}
        </div>
        <h2 title={step?.name ?? wf?.name}>{step?.name ?? (conn ? `${wf?.steps.find((s) => s.id === conn.from.step)?.name ?? '?'} → ${wf?.steps.find((s) => s.id === conn.to.step)?.name ?? '?'}` : wf?.name)}</h2>
        {step || conn ? (
          <div className="x-acts">
            {step ? (
              <button type="button" className="fb-btn is-quiet is-small" disabled={!editing} title={editing ? 'Delete this block (Delete key)' : 'Press ✎ Edit at the top first'} onClick={deleteSelection}>
                Delete
              </button>
            ) : null}
            <button type="button" className="fb-btn is-quiet is-small" aria-label="Close" title="Show the workflow (Esc)" onClick={() => editor().getState().select(null)}>
              ✕
            </button>
          </div>
        ) : null}
      </header>
      <div className="x-tabs">
        <Segmented
          label="Inspector tab"
          value={tab}
          onChange={(v) => editor().getState().setUi({ inspectorTab: v })}
          options={[
            { value: 'details', label: 'Details' },
            { value: 'problems', label: <span className={nErr ? 'x-tab-err' : ''}>Problems ({probs.length})</span> },
          ]}
        />
      </div>
      <div className="x-body">
        {tab === 'details' && probs.length > 0 && (step || conn) ? (
          <button type="button" className={`fb-callout is-btn ${nErr ? 'is-err' : 'is-warn'}`} onClick={() => editor().getState().setUi({ inspectorTab: 'problems' })}>
            {nErr ? `✗ ${nErr} error${nErr > 1 ? 's' : ''}` : `! ${probs.length} warning${probs.length > 1 ? 's' : ''}`} on this {step ? 'block' : 'connection'} · Show
          </button>
        ) : null}
        {tab === 'problems' ? (
          <ProblemList items={probs} showWorkflow={false} empty={step ? 'No problems on this block.' : conn ? 'No problems on this connection.' : 'No problems in this workflow.'} />
        ) : (
          <fieldset className="fb-lockset" disabled={!editing}>
            {step ? <StepDetails key={step.id} doc={doc} wf={wfId} step={step} /> : conn ? <ConnectionDetails key={conn.id} doc={doc} wf={wfId} conn={conn} /> : <WorkflowDetails doc={doc} wf={wfId} />}
          </fieldset>
        )}
      </div>
    </aside>
  );
}
