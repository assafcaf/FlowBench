/**
 * The shared picker (docs/03 §3.1): search, groups by scope (Library / this workflow), each row
 * shows the chip it will insert. Every reference field in the app opens it; nothing is typed.
 * Picking an agent for a step (round 4, ux-research F5): each agent says what it takes and gives
 * where it is used, the ones that fit the step's ports come first, and the current one is marked.
 */
import { workflowPorts } from '@flowbench/core';
import type { Slug, WorkflowFile } from '@flowbench/schema';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { currentWorkflow, editor, useEditor, type PickerRequest } from '../store/editor';
import { addWorkflow, entitiesOf, entityBlurb, newEntity, wfOf } from '../store/ops';
import { Chip, StepChip } from './Chip';
import { Button } from './controls';
import { Icon, type TypeIconKind } from './Icon';
import { ENTITY, STEP, isEntityKind } from './types';
import { nameOf } from '../store/names';

export interface PickOption {
  value: string;
  label: string;
  blurb: string;
  group: string;
  /** The type icon its chip wears. */
  icon: TypeIconKind;
  chosen: boolean;
  /** Agents: the artifacts it takes and gives where it is already used. */
  takes?: string[];
  gives?: string[];
  /** Agents, picked for a step: whether its takes/gives cover the step's ports (unknown if unused). */
  fits?: boolean;
  /** The one the step uses now. */
  current?: boolean;
}

const uniq = (xs: string[]) => [...new Set(xs)];

/** Agent rows for a step `at`: takes → gives from its other uses, fit against the step's ports. */
function agentFit(doc: WorkflowFile, wfId: string, at: Slug | undefined, opts: PickOption[]): PickOption[] {
  const uses = doc.workflows.flatMap((w) => w.steps.map((s) => ({ w, s })));
  const wf = wfOf(doc, wfId);
  const me = at ? wf?.steps.find((s) => s.id === at) : undefined;
  const ports = me && wf ? workflowPorts(wf, doc).get(me.id) : undefined;
  const need = {
    in: uniq((ports?.inputs ?? []).flatMap((p) => (p.artifact ? [p.artifact] : []))),
    out: uniq((ports?.outputs ?? []).flatMap((p) => (p.artifact ? [p.artifact] : []))),
  };
  return opts.map((o) => {
    const mine = uses.filter((u) => u.s.kind === 'agent' && u.s.agent === o.value);
    const takes = uniq(mine.flatMap((u) => (u.s.inputs ?? []).map((p) => p.artifact ?? p.name)));
    const gives = uniq(mine.flatMap((u) => (u.s.outputs ?? []).map((p) => p.artifact ?? p.name)));
    const current = me?.kind === 'agent' && me.agent === o.value;
    const fits = !me || !mine.length ? undefined : need.in.every((a) => takes.includes(a)) && need.out.every((a) => gives.includes(a));
    return { ...o, takes, gives, fits: current || fits, current, chosen: me ? false : o.chosen };
  });
}
const fitRank = (o: PickOption) => (o.current ? 0 : o.fits === true ? 1 : o.fits === undefined ? 2 : 3);

/** Options for a request, grouped by scope, filtered by `q` (prefix matches first). */
export function pickOptions(doc: WorkflowFile, wfId: string, req: Pick<PickerRequest, 'kind' | 'exclude' | 'steps'>, q = '', at?: Slug): PickOption[] {
  const ex = new Set(req.exclude ?? []);
  let opts: PickOption[];
  if (isEntityKind(req.kind)) {
    const icon = { entity: req.kind };
    opts = entitiesOf(doc, req.kind).map((e) => ({ value: e.name, label: e.name, blurb: entityBlurb(e), group: 'Library', icon, chosen: ex.has(e.name) }));
    if (req.kind === 'agent') opts = agentFit(doc, wfId, at, opts).sort((a, b) => fitRank(a) - fitRank(b));
  } else if (req.kind === 'workflow') {
    opts = doc.workflows
      .filter((w) => w.id !== doc.root && w.id !== wfId)
      .map((w) => ({ value: w.id, label: w.name, blurb: w.description || `${w.steps.length} blocks`, group: 'This file', icon: { entity: 'workflow' as const }, chosen: ex.has(w.id) }));
  } else {
    const wf = wfOf(doc, wfId);
    opts = (req.steps ?? [])
      .map((id) => wf?.steps.find((s) => s.id === id))
      .filter((s) => !!s)
      .map((s) => ({
        value: s.id,
        label: nameOf(doc, wfId, s.id),
        blurb: STEP[s.kind].word,
        group: 'This workflow',
        icon: { step: s.kind },
        chosen: ex.has(s.id),
      }));
  }
  const t = q.trim().toLowerCase();
  if (!t) return opts;
  const hit = opts.filter((o) => o.label.toLowerCase().includes(t) || o.value.includes(t) || o.blurb.toLowerCase().includes(t));
  const starts = (o: PickOption) => (o.label.toLowerCase().startsWith(t) ? 0 : 1);
  return hit.sort((a, b) => starts(a) - starts(b) || (req.kind === 'agent' ? fitRank(a) - fitRank(b) : 0));
}

export function Picker() {
  const req = useEditor((s) => s.ui.picker);
  if (!req) return null;
  return <PickerDialog req={req} />;
}

function PickerDialog({ req }: { req: PickerRequest }) {
  const doc = useEditor((s) => s.doc);
  const wfId = useEditor(currentWorkflow);
  const sel = useEditor((s) => s.ui.selection);
  const at = req.kind === 'agent' && sel?.kind === 'step' ? sel.id : undefined;
  const [q, setQ] = useState('');
  const [i, setI] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const uid = useId().replace(/:/g, '');
  const opts = useMemo(() => pickOptions(doc, wfId, req, q, at).filter((o) => !o.chosen), [doc, wfId, req, q, at]);
  const chosen = useMemo(() => pickOptions(doc, wfId, req, '', at).filter((o) => o.chosen), [doc, wfId, req, at]);
  useEffect(() => input.current?.focus(), []);
  useEffect(() => setI(0), [q]);

  const close = () => editor().getState().setUi({ picker: null });
  const choose = (v: string) => {
    close();
    if (!opts.find((o) => o.value === v)?.current) req.onPick(v);
  };
  const createNew = () => {
    const st = editor().getState();
    let made = '';
    if (isEntityKind(req.kind)) {
      const k = req.kind;
      st.edit((d) => {
        made = newEntity(d, k, q);
      });
    } else if (req.kind === 'workflow') {
      st.edit((d) => {
        made = addWorkflow(d, q.trim() || 'New workflow');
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
                    <div key={o.value} id={optId(idx)} role="option" aria-selected={idx === i} aria-current={o.current || undefined} className={`x-opt${idx === i ? ' is-on' : ''}`} onMouseEnter={() => setI(idx)} onMouseDown={(e) => e.preventDefault()} onClick={() => choose(o.value)}>
                      {'step' in o.icon ? <StepChip inert step={{ id: o.value, name: o.label, kind: o.icon.step }} workflow={wfId} /> : <Chip inert kind={o.icon.entity} name={o.label} />}
                      <span className="x-b">{o.takes?.length || o.gives?.length ? <Fit takes={o.takes ?? []} gives={o.gives ?? []} /> : o.blurb}</span>
                      {o.current ? (
                        <span className="x-cur">
                          <Icon name="check" size={14} /> Current
                        </span>
                      ) : null}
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
                ) : 'step' in o.icon ? (
                  <StepChip key={o.value} inert step={{ id: o.value, name: o.label, kind: o.icon.step }} workflow={wfId} />
                ) : (
                  <Chip key={o.value} inert kind={o.icon.entity} name={o.label} />
                ),
              )}
            </div>
          </div>
        ) : null}
        {req.kind === 'step' && req.newBlock ? (
          <footer>
            <Button
              kind="quiet"
              onClick={() => {
                const run = req.newBlock;
                close();
                run?.();
              }}
            >
              <Icon name="add" size={14} /> New block…
            </Button>
          </footer>
        ) : null}
        {req.allowNew && (isEntityKind(req.kind) || req.kind === 'workflow') ? (
          <footer>
            <Button kind="quiet" onClick={createNew}>
              <Icon name="add" size={14} /> New {kindWord}
              {q.trim() ? ` "${q.trim()}"` : ''}
            </Button>
          </footer>
        ) : null}
      </div>
    </div>
  );
}

/** "takes spec → gives plan, tasks": what an agent works on where it is already used. */
function Fit({ takes, gives }: { takes: string[]; gives: string[] }) {
  return (
    <>
      takes {takes.join(', ') || 'nothing'} <Icon name="arrow" size={14} className="x-arr" />
      <span className="sr">,</span> gives {gives.join(', ') || 'nothing'}
    </>
  );
}
