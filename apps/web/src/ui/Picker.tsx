/**
 * The shared picker (docs/03 §3.1): search, groups by scope (Library / this workflow), each row
 * shows the chip it will insert. Every reference field in the app opens it; nothing is typed.
 */
import type { WorkflowFile } from '@flowbench/schema';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { currentWorkflow, editor, useEditor, type PickerRequest } from '../store/editor';
import { addWorkflow, entitiesOf, entityBlurb, newEntity, wfOf } from '../store/ops';
import { Chip } from './Chip';
import { Icon, TypeIcon, type TypeIconKind } from './Icon';
import { ENTITY, STEP, isEntityKind } from './types';

export interface PickOption {
  value: string;
  label: string;
  blurb: string;
  group: string;
  /** The type icon its chip wears. */
  icon: TypeIconKind;
  chosen: boolean;
}

/** Options for a request, grouped by scope, filtered by `q` (prefix matches first). */
export function pickOptions(doc: WorkflowFile, wfId: string, req: Pick<PickerRequest, 'kind' | 'exclude' | 'steps'>, q = ''): PickOption[] {
  const ex = new Set(req.exclude ?? []);
  let opts: PickOption[] = [];
  if (isEntityKind(req.kind)) {
    const icon = { entity: req.kind };
    opts = entitiesOf(doc, req.kind).map((e) => ({ value: e.name, label: e.name, blurb: entityBlurb(e), group: 'Library', icon, chosen: ex.has(e.name) }));
  } else if (req.kind === 'workflow') {
    opts = doc.workflows
      .filter((w) => w.id !== doc.root && w.id !== wfId)
      .map((w) => ({ value: w.id, label: w.name, blurb: w.description || `${w.steps.length} blocks`, group: 'This file', icon: { entity: 'workflow' as const }, chosen: ex.has(w.id) }));
  } else {
    const wf = wfOf(doc, wfId);
    opts = (req.steps ?? [])
      .map((id) => wf?.steps.find((s) => s.id === id))
      .filter((s) => !!s)
      .map((s) => ({ value: s.id, label: s.name, blurb: STEP[s.kind].word, group: 'This workflow', icon: { step: s.kind }, chosen: ex.has(s.id) }));
  }
  const t = q.trim().toLowerCase();
  if (!t) return opts;
  const hit = opts.filter((o) => o.label.toLowerCase().includes(t) || o.value.includes(t) || o.blurb.toLowerCase().includes(t));
  const starts = (o: PickOption) => (o.label.toLowerCase().startsWith(t) ? 0 : 1);
  return hit.sort((a, b) => starts(a) - starts(b));
}

export function Picker() {
  const req = useEditor((s) => s.ui.picker);
  if (!req) return null;
  return <PickerDialog req={req} />;
}

function PickerDialog({ req }: { req: PickerRequest }) {
  const doc = useEditor((s) => s.doc);
  const wfId = useEditor(currentWorkflow);
  const [q, setQ] = useState('');
  const [i, setI] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const uid = useId().replace(/:/g, '');
  const opts = useMemo(() => pickOptions(doc, wfId, req, q).filter((o) => !o.chosen), [doc, wfId, req, q]);
  const chosen = useMemo(() => pickOptions(doc, wfId, req).filter((o) => o.chosen), [doc, wfId, req]);
  useEffect(() => input.current?.focus(), []);
  useEffect(() => setI(0), [q]);

  const close = () => editor().getState().setUi({ picker: null });
  const choose = (v: string) => {
    close();
    req.onPick(v);
  };
  const createNew = () => {
    const st = editor().getState();
    let made = '';
    if (isEntityKind(req.kind)) {
      const k = req.kind;
      st.edit((d) => {
        made = newEntity(d, k);
      });
    } else if (req.kind === 'workflow') {
      st.edit((d) => {
        made = addWorkflow(d, 'New workflow');
      });
    }
    if (made) choose(made);
  };
  const groups = [...new Set(opts.map((o) => o.group))];
  const kindWord = isEntityKind(req.kind) ? ENTITY[req.kind].word.toLowerCase() : req.kind === 'workflow' ? 'nested workflow' : 'block';

  const optId = (n: number) => `${uid}-o${n}`;
  const move = (to: number) => {
    if (!opts.length) return;
    const n = Math.max(0, Math.min(to, opts.length - 1));
    setI(n);
    document.getElementById(optId(n))?.scrollIntoView({ block: 'nearest' });
  };

  return (
    <div className="fb-overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="fb-picker" role="dialog" aria-modal="true" aria-labelledby={`${uid}-t`}>
        <header>
          <h2 id={`${uid}-t`}>{req.title}</h2>
          <input
            ref={input}
            className="fb-input"
            role="combobox"
            aria-label={`Search ${kindWord}s`}
            aria-expanded="true"
            aria-controls={`${uid}-l`}
            aria-autocomplete="list"
            aria-activedescendant={opts[i] ? optId(i) : undefined}
            placeholder={`Search ${kindWord}s`}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              const to = { ArrowDown: i + 1, ArrowUp: i - 1, PageDown: i + 8, PageUp: i - 8 }[e.key];
              if (to !== undefined) {
                e.preventDefault();
                move(to);
              } else if (e.key === 'Escape') close();
              else if (e.key === 'Enter' && opts[i]) {
                e.preventDefault();
                choose(opts[i]!.value);
              }
            }}
          />
        </header>
        <div className="x-list" role="listbox" id={`${uid}-l`} aria-labelledby={`${uid}-t`}>
          {groups.map((g, gi) => (
            <div key={g} className="x-group" role="group" aria-labelledby={`${uid}-g${gi}`}>
              <div className="x-gh" id={`${uid}-g${gi}`} role="presentation">
                {g}
              </div>
              {opts
                .filter((o) => o.group === g)
                .map((o) => {
                  const idx = opts.indexOf(o);
                  return (
                    <div key={o.value} id={optId(idx)} role="option" aria-selected={idx === i} className={`x-opt${idx === i ? ' is-on' : ''}`} onMouseEnter={() => setI(idx)} onMouseDown={(e) => e.preventDefault()} onClick={() => choose(o.value)}>
                      <span className="fb-chip is-static">
                        <span className="x-g" aria-hidden>
                          <TypeIcon kind={o.icon} size={14} />
                        </span>
                        <span className="x-t">{o.label}</span>
                      </span>
                      <span className="x-b">{o.blurb}</span>
                    </div>
                  );
                })}
            </div>
          ))}
          {!opts.length ? (
            <div className="fb-empty" role="presentation">
              {q ? `No ${kindWord} matches "${q}".` : `There is no ${kindWord} to pick here.`}
            </div>
          ) : null}
        </div>
        {chosen.length ? (
          <div className="x-chosen-wrap">
            <div className="x-gh">Already here</div>
            <div className="x-chosen">
              {chosen.map((o) =>
                isEntityKind(req.kind) ? (
                  <Chip key={o.value} kind={req.kind} name={o.value} />
                ) : (
                  <span key={o.value} className="fb-chip is-static">
                    <span className="x-t">{o.label}</span>
                  </span>
                ),
              )}
            </div>
          </div>
        ) : null}
        {req.allowNew && (isEntityKind(req.kind) || req.kind === 'workflow') ? (
          <footer>
            <button type="button" className="fb-btn is-ghost" onClick={createNew}>
              <Icon name="add" size={14} /> New {kindWord}
            </button>
          </footer>
        ) : null}
      </div>
    </div>
  );
}
