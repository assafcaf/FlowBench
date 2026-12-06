/**
 * Quick-add: the one list for adding a block (round 3, canvas F4). It opens from the rail's "+",
 * N or "/", a wire's "+", a wire dropped on empty canvas and the right-click menu, always anchored
 * where you asked. It lists Library agents (those whose blocks take the wire's artifact first)
 * and the block kinds, with the same SVG icons as the canvas. A kind that runs something (Script,
 * pass/fail, Sub-workflow, Agent step) asks which one as a second step of the same list.
 */
import { nameOf as stepNameOf } from '../store/names';
import type { Port, Slug, StepKind, WorkflowFile } from '@flowbench/schema';
import { useEffect, useMemo, useRef, useState } from 'react';
import { currentWorkflow, editor, useEditor } from '../store/editor';
import { addWorkflow, canGive, canTake, connectionArtifact, newEntity, wfOf, type NewStepOpts } from '../store/ops';
import { Icon, TypeIcon, type TypeIconKind } from '../ui/Icon';
import { pickOptions } from '../ui/Picker';
import { STEP } from '../ui/types';
import { placeBlock } from './actions';
import { useCanvasUi, type QuickReq } from './ui';

export interface QuickOpt {
  key: string;
  group: string;
  icon: TypeIconKind;
  label: string;
  blurb: string;
  /** False: its blocks take something else (still pickable, drawn dimmed). */
  fits: boolean;
  kind: StepKind;
  agent?: Slug;
}

const KIND_HINT: Partial<Record<StepKind, string>> = {
  gate: 'A person approves or rejects',
  check: 'A script’s exit code picks pass or fail',
  script: 'Runs a Library script',
  workflow: 'A workflow as one block',
  end: 'Where the flow finishes',
  trigger: 'Where the flow starts',
  agent: 'A Library agent does a task',
};

/** What a kind that runs something picks next, and the word for a new one. */
const NEXT: Partial<Record<StepKind, { kind: 'agent' | 'script' | 'workflow'; title: string; fresh: string }>> = {
  agent: { kind: 'agent', title: 'Which agent?', fresh: 'New agent' },
  script: { kind: 'script', title: 'Which script?', fresh: 'New script' },
  check: { kind: 'script', title: 'Which script decides?', fresh: 'New script' },
  workflow: { kind: 'workflow', title: 'Which workflow?', fresh: 'New sub-workflow' },
};

const listPorts = (ps: Array<{ name: string; artifact?: string }>) => ps.map((p) => p.artifact ?? p.name).join(', ');

/** The artifact the new block takes or gives: the dragged wire's, or the wire it goes on. */
function artOf(doc: WorkflowFile, wfId: Slug, req: Pick<QuickReq, 'from' | 'to' | 'splice'>): string | undefined {
  if (req.from?.artifact ?? req.to?.artifact) return req.from?.artifact ?? req.to?.artifact;
  const wf = wfOf(doc, wfId);
  const c = req.splice ? wf?.connections.find((x) => x.id === req.splice) : undefined;
  return c && wf ? connectionArtifact(doc, wf, c) : undefined;
}

/** The port a block made for this request carries: the dragged wire's, or the wire it goes on. */
export function carriedPort(doc: WorkflowFile, wfId: Slug, req: Pick<QuickReq, 'from' | 'to' | 'splice'>): Port | undefined {
  const conn = req.splice ? wfOf(doc, wfId)?.connections.find((x) => x.id === req.splice) : undefined;
  // on a wire, the receiver's name for it (a Gate's way out is named for its decision, not for what it carries)
  const name = req.from?.port ?? req.to?.port ?? conn?.to.port ?? conn?.from.port;
  if (!name) return undefined;
  const art = artOf(doc, wfId, req);
  return { name, ...(art ? { artifact: art } : {}) };
}

/** The quick-add rows for a request, filtered by `q`. */
export function quickOptions(doc: WorkflowFile, wfId: Slug, req: Pick<QuickReq, 'from' | 'to' | 'splice'>, q = ''): QuickOpt[] {
  const wf = wfOf(doc, wfId);
  const art = artOf(doc, wfId, req);
  const needIn = !!req.from || !!req.splice;
  const needOut = !!req.to || !!req.splice;
  const ok = (k: StepKind) => (!needIn || canTake(k)) && (!needOut || canGive(k));
  const out: QuickOpt[] = [];
  const steps = doc.workflows.flatMap((w) => w.steps);
  for (const a of doc.library.agents) {
    const uses = steps.filter((s) => s.kind === 'agent' && s.agent === a.name);
    const takes = uses.flatMap((s) => s.inputs ?? []);
    const gives = uses.flatMap((s) => s.outputs ?? []);
    const fits = !art || !uses.length || (needIn ? takes : gives).some((p) => p.artifact === art);
    const blurb = uses.length ? `takes ${listPorts(takes) || 'nothing'}` : a.description || '';
    out.push({ key: `agent:${a.name}`, group: art && fits && uses.length ? `Takes ${art}` : 'Agents', icon: { entity: 'agent' }, label: a.name, blurb, fits, kind: 'agent', agent: a.name });
  }
  const hasTrigger = wf?.steps.some((s) => s.kind === 'trigger');
  const kinds: StepKind[] = ['gate', 'agent', 'script', 'check', 'workflow', 'end', ...(hasTrigger || needIn ? [] : (['trigger'] as StepKind[]))];
  for (const k of kinds) {
    if (!ok(k)) continue;
    out.push({ key: `kind:${k}`, group: 'Blocks', icon: { step: k }, label: STEP[k].word, blurb: KIND_HINT[k] ?? '', fits: true, kind: k });
  }
  const order = (o: QuickOpt) => (o.group.startsWith('Takes') ? 0 : o.group === 'Blocks' ? 1 : o.fits ? 2 : 3);
  const t = q.trim().toLowerCase();
  const hit = t ? out.filter((o) => o.label.toLowerCase().includes(t) || o.blurb.toLowerCase().includes(t)) : out;
  return hit.sort((a, b) => order(a) - order(b) || (t ? Number(!a.label.toLowerCase().startsWith(t)) - Number(!b.label.toLowerCase().startsWith(t)) : 0));
}

export function QuickAdd() {
  const req = useCanvasUi((s) => s.quick);
  if (!req) return null;
  return <QuickPopover req={req} />;
}

interface Row {
  key: string;
  group: string;
  icon: TypeIconKind | 'add';
  label: string;
  blurb: string;
  dim?: boolean;
  run: () => void;
}

function QuickPopover({ req }: { req: QuickReq }) {
  const doc = useEditor((s) => s.doc);
  const wfId = useEditor(currentWorkflow);
  const [q, setQ] = useState('');
  const [i, setI] = useState(0);
  const [then, setThen] = useState<StepKind | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => input.current?.focus(), [then]);
  useEffect(() => setI(0), [q, then]);
  const close = () => useCanvasUi.getState().openQuick(null);
  const place = (kind: StepKind, opts: NewStepOpts) => {
    close();
    placeBlock(kind, opts, req);
  };

  const rows: Row[] = useMemo(() => {
    const next = then ? NEXT[then] : undefined;
    if (then && next) {
      const key = next.kind === 'workflow' ? 'workflow' : next.kind;
      const icon: TypeIconKind = { entity: next.kind };
      const list: Row[] = pickOptions(doc, wfId, { kind: next.kind }, q).map((o) => ({
        key: o.value,
        group: '',
        icon,
        label: o.label,
        blurb: o.blurb,
        run: () => place(then, { [key]: o.value }),
      }));
      const typed = q.trim();
      list.push({
        key: '+new',
        group: '',
        icon: 'add',
        label: typed ? `${next.fresh} "${typed}"` : next.fresh,
        blurb: '',
        // The new entity and the block that uses it are one edit (one Undo takes both back). A
        // sub-workflow made on a wire takes what the wire carries and gives it back, so the
        // block goes on the wire wired.
        run: () => {
          close();
          const carry = carriedPort(doc, wfId, req);
          placeBlock(then, {}, req, (d) => ({ [key]: next.kind === 'workflow' ? addWorkflow(d, typed || 'New workflow', false, carry) : newEntity(d, next.kind, typed) }));
        },
      });
      return list;
    }
    return quickOptions(doc, wfId, req, q).map((o) => ({
      key: o.key,
      group: o.group,
      icon: o.icon,
      label: o.label,
      blurb: o.blurb,
      dim: !o.fits,
      run: () => (o.agent ? place(o.kind, { agent: o.agent }) : NEXT[o.kind] ? (setThen(o.kind), setQ('')) : place(o.kind, {})),
    }));
  }, [doc, wfId, req, q, then]);

  const wf = wfOf(doc, wfId);
  const nameOf = (id: Slug) => stepNameOf(doc, wfId, id);
  const conn = req.splice ? wf?.connections.find((c) => c.id === req.splice) : undefined;
  const title = then
    ? NEXT[then]!.title
    : conn
      ? `Between "${nameOf(conn.from.step)}" and "${nameOf(conn.to.step)}"`
      : req.from
        ? `After "${nameOf(req.from.step)}"`
        : req.to
          ? `Before "${nameOf(req.to.step)}"`
          : 'Add a block';

  // Keep the popover on screen.
  const [pos, setPos] = useState(req.screen);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ x: Math.max(8, Math.min(req.screen.x, innerWidth - r.width - 8)), y: Math.max(8, Math.min(req.screen.y, innerHeight - r.height - 8)) });
  }, [req.screen]);

  const groups = [...new Set(rows.map((o) => o.group))];
  return (
    <div className="fb-qa-scrim" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="fb-qa" ref={box} role="dialog" aria-label={title} style={{ left: pos.x, top: pos.y }}>
        <header>
          <div className="x-title">
            {then ? (
              <button type="button" className="x-back" aria-label="Back" onClick={() => (setThen(null), setQ(''))}>
                <Icon name="arrow" size={14} />
              </button>
            ) : null}
            <span>{title}</span>
          </div>
          <input
            ref={input}
            className="fb-input"
            placeholder="Type to filter"
            aria-label="Filter"
            aria-controls="fb-qa-list"
            aria-activedescendant={rows[i] ? `qa-${rows[i]!.key}` : undefined}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                if (then) {
                  setThen(null);
                  setQ('');
                } else close();
              }
              if (e.key === 'Backspace' && then && !q) {
                setThen(null);
              }
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setI((n) => Math.min(n + 1, rows.length - 1));
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setI((n) => Math.max(n - 1, 0));
              }
              if (e.key === 'Enter' && rows[i]) rows[i]!.run();
            }}
          />
        </header>
        <div className="x-list" id="fb-qa-list" role="listbox" aria-label={title}>
          {groups.map((g) => (
            <div key={g || 'all'} className="x-group" role="group" aria-label={g || title}>
              {g ? <div className="x-gh">{g}</div> : null}
              {rows
                .filter((o) => o.group === g)
                .map((o) => {
                  const idx = rows.indexOf(o);
                  return (
                    <div
                      key={o.key}
                      id={`qa-${o.key}`}
                      role="option"
                      aria-selected={idx === i}
                      className={`x-opt${idx === i ? ' is-on' : ''}${o.dim ? ' is-dim' : ''}`}
                      onMouseEnter={() => setI(idx)}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={o.run}
                    >
                      {o.icon === 'add' ? <Icon name="add" size={16} /> : <TypeIcon kind={o.icon} size={16} />}
                      <span className="x-l">{o.label}</span>
                      <span className="x-b">{o.blurb}</span>
                    </div>
                  );
                })}
            </div>
          ))}
          {!rows.length ? <div className="fb-empty">Nothing matches "{q}".</div> : null}
        </div>
      </div>
    </div>
  );
}

/** Opens the quick-add for a wire dropped on empty canvas. */
export function quickFromDrop(screen: { x: number; y: number }, at: { x: number; y: number }, end: { from?: QuickReq['from']; to?: QuickReq['to'] }): void {
  const st = editor().getState();
  if (!st.draft) return;
  useCanvasUi.getState().openQuick({ screen, at, ...end });
}
