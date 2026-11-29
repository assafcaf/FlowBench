/**
 * Right panel: the selected block or connection, else the workflow. Tabs Details | Problems.
 * The lock is designed, not explained (lock.tsx); focus never drops to the page after a pick, an
 * add, Edit or a delete (accessibility F3); F6 reaches this panel from anywhere in the editor.
 */
import type { Slug } from '@flowbench/schema';
import { useEffect, useRef } from 'react';
import { deleteSelection } from '../canvas/actions';
import { currentWorkflow, editor, useEditor } from '../store/editor';
import { wfOf } from '../store/ops';
import { Tabs } from '../ui/controls';
import { editThen } from '../ui/editGate';
import { ICON } from '../ui/icons';
import { Icon } from '../ui/Icon';
import { layoutStore } from '../shell/layout';
import { STEP } from '../ui/types';
import { forConnection, forStep, useDiagnostics } from '../validate/diagnostics';
import { ProblemList } from '../validate/ProblemList';
import { ConnectionDetails } from './ConnectionDetails';
import { KIND_WORD } from './connect';
import { LockedBar, lockGuard, useLockedFields, useRegionKeys } from './lock';
import { StepDetails } from './StepDetails';
import { WireGlyph } from './WireGlyph';
import { WorkflowDetails } from './WorkflowDetails';
import './inspector.css';

const KIND_WORD_STEP = (k: keyof typeof STEP) => (k === 'workflow' ? 'Sub-workflow' : STEP[k].word);

/** Focus the inspector's Name field (after a block is added). */
export function focusInspectorName(): void {
  requestAnimationFrame(() => {
    const el = document.querySelector<HTMLInputElement>('.fb-inspector .x-name input');
    if (el) {
      el.focus();
      el.select();
    }
  });
}

const lost = () => !document.activeElement || document.activeElement === document.body || !document.activeElement.isConnected;

/** Where focus goes when the Picker closes or a block is added: never the page body. */
function useFocusFlow(): void {
  useEffect(() => {
    const store = editor();
    let opener: HTMLElement | null = null;
    let before = new Set<Slug>();
    const stepsNow = () => new Set((wfOf(store.getState().doc, currentWorkflow(store.getState()))?.steps ?? []).map((s) => s.id));
    return store.subscribe((s, p) => {
      if (s.ui.picker && !p.ui.picker) {
        opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        before = stepsNow();
      }
      const sel = s.ui.selection;
      const fresh = sel?.kind === 'step' && sel !== p.ui.selection && !(wfOf(p.doc, currentWorkflow(p))?.steps.some((x) => x.id === sel.id)) && !!wfOf(s.doc, currentWorkflow(s))?.steps.some((x) => x.id === sel.id);
      if (!s.ui.picker && p.ui.picker) {
        const o = opener;
        requestAnimationFrame(() => {
          if (!lost()) return;
          const now = store.getState().ui.selection;
          const madeNew = now?.kind === 'step' && !before.has(now.id);
          if (madeNew) return focusInspectorName();
          if (o?.isConnected) return o.focus();
          document.querySelector<HTMLElement>('.fb-inspector h2')?.focus();
        });
      } else if (fresh && !s.ui.picker) {
        // A block added without a picker (Trigger, Gate, End): name it next.
        const from = document.activeElement;
        requestAnimationFrame(() => {
          if (lost() || from?.closest('.fb-left, .fb-lrail')) focusInspectorName();
        });
      }
    });
  }, []);
}

export function Inspector() {
  const doc = useEditor((s) => s.doc);
  const wfId = useEditor(currentWorkflow);
  const sel = useEditor((s) => s.ui.selection);
  const tab = useEditor((s) => s.ui.inspectorTab);
  const editing = useEditor((s) => !!s.draft);
  const diags = useDiagnostics();
  const body = useRef<HTMLDivElement>(null);
  useLockedFields(body, !editing);
  useRegionKeys();
  useFocusFlow();
  const wf = wfOf(doc, wfId);
  const step = sel?.kind === 'step' ? wf?.steps.find((s) => s.id === sel.id) : undefined;
  const conn = sel?.kind === 'connection' ? wf?.connections.find((c) => c.id === sel.id) : undefined;
  const conns = new Set(wf?.connections.filter((c) => step && (c.from.step === step.id || c.to.step === step.id)).map((c) => c.id));
  const probs = step ? forStep(diags, wfId, step.id, conns) : conn ? forConnection(diags, wfId, conn.id) : diags.filter((d) => d.at.workflow === wfId || d.at.workflow === undefined);
  const nErr = probs.filter((d) => d.level === 'error').length;
  const k = step ? STEP[step.kind] : undefined;
  const nameOf = (id: Slug) => wf?.steps.find((s) => s.id === id)?.name ?? 'missing block';
  const title = step?.name ?? (conn ? `${nameOf(conn.from.step)} → ${nameOf(conn.to.step)}` : (wf?.name ?? ''));

  return (
    <aside className="fb-inspector fb-insp" aria-label="Inspector" aria-keyshortcuts="F6">
      <header>
        <div className="x-kind">
          {k && step ? (
            <>
              <span className="x-g" style={{ color: k.hue }} aria-hidden>
                {k.glyph}
              </span>
              {KIND_WORD_STEP(step.kind)}
            </>
          ) : conn ? (
            <>
              <WireGlyph kind={conn.kind} word={false} /> {KIND_WORD[conn.kind]} connection
            </>
          ) : (
            <>{wf && wf.id !== doc.root && !wf.steps.some((s) => s.kind === 'trigger' && s.on !== 'called') ? 'Sub-workflow' : 'Workflow'}</>
          )}
        </div>
        <h2 tabIndex={-1}>{title}</h2>
        {
          <div className="x-acts">
            {step ? (
              <button
                type="button"
                className="fb-btn is-quiet is-small"
                aria-keyshortcuts="Delete"
                onClick={() =>
                  editThen(() => {
                    deleteSelection();
                    requestAnimationFrame(() => document.querySelector<HTMLElement>('.fb-inspector h2')?.focus());
                  })
                }
              >
                Delete
              </button>
            ) : null}
            <button type="button" className="fb-btn is-quiet is-small x-close" aria-label="Close the inspector" title="Close (Esc)" aria-keyshortcuts="Escape" onClick={() => {
              editor().getState().select(null);
              layoutStore.getState().setDetails(false);
              requestAnimationFrame(() => document.querySelector<HTMLElement>('.fb-canvas .react-flow__pane, .fb-canvas')?.focus());
            }}>
              <Icon name="close" size={16} />
            </button>
          </div>
        }
      </header>
      <div className="x-tabs">
        <Tabs
          id="insp"
          small
          label="Inspector tab"
          value={tab}
          onChange={(v) => editor().getState().setUi({ inspectorTab: v })}
          items={[
            { value: 'details', label: 'Details' },
            { value: 'problems', label: <span className={nErr ? 'x-tab-err' : ''}>Problems ({probs.length})</span> },
          ]}
        />
      </div>
      <div className="x-body" role="tabpanel" id="insp-panel" aria-labelledby={`insp-tab-${tab}`} ref={body} {...lockGuard(!editing && tab === 'details')}>
        {!editing && tab === 'details' ? <LockedBar panel={body} /> : null}
        {tab === 'details' && probs.length > 0 && (step || conn) ? (
          <button type="button" className={`fb-callout is-btn ${nErr ? 'is-err' : 'is-warn'}`} onClick={() => editor().getState().setUi({ inspectorTab: 'problems' })}>
            {nErr ? `${ICON.error} ${nErr} error${nErr > 1 ? 's' : ''}` : `${ICON.warn} ${probs.length} warning${probs.length > 1 ? 's' : ''}`} on this {step ? 'block' : 'connection'} · Show
          </button>
        ) : null}
        {tab === 'problems' ? (
          <ProblemList items={probs} showWorkflow={false} empty={step ? 'No problems on this block.' : conn ? 'No problems on this connection.' : 'No problems in this workflow.'} />
        ) : step ? (
          <StepDetails key={step.id} doc={doc} wf={wfId} step={step} />
        ) : conn ? (
          <ConnectionDetails key={conn.id} doc={doc} wf={wfId} conn={conn} />
        ) : (
          <WorkflowDetails doc={doc} wf={wfId} />
        )}
      </div>
    </aside>
  );
}
