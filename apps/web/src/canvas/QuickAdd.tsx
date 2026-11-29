/**
 * Quick-add (canvas F1): the popover that opens where a wire is dropped on empty canvas, on "/"
 * or N, and from the context menu. It lists Library agents (the ones whose blocks already take
 * the dragged artifact first) and the block kinds; picking one places the block there, wired and
 * typed. Kinds that need a Library script or a sub-workflow pick it next, in the shared picker.
 */
import type { Slug, StepKind, WorkflowFile } from '@flowbench/schema';
import { useEffect, useMemo, useRef, useState } from 'react';
import { currentWorkflow, editor, useEditor } from '../store/editor';
import { canGive, canTake, wfOf } from '../store/ops';
import { ENTITY, STEP } from '../ui/types';
import { pickFor, placeBlock } from './actions';
import { useCanvasUi, type QuickReq } from './ui';

export interface QuickOpt {
  key: string;
  group: string;
  glyph: string;
  hue: string;
  label: string;
  blurb: string;
  /** False: its blocks take something else (still pickable, drawn dimmed). */
  fits: boolean;
  kind: StepKind;
  agent?: Slug;
}

const KIND_HINT: Partial<Record<StepKind, string>> = {
  gate: 'A person decides: approve or reject',
  check: 'A script whose exit code picks pass or fail…',
  script: 'Runs a Library script…',
  workflow: 'A sub-workflow as one block…',
  end: 'Where the flow finishes',
  trigger: 'Where the flow starts',
  agent: 'Pick a Library agent, or make a new one…',
};

const listPorts = (ps: Array<{ name: string; artifact?: string }>) => ps.map((p) => p.artifact ?? p.name).join(', ');

/** The quick-add rows for a request, filtered by `q`. */
export function quickOptions(doc: WorkflowFile, wfId: Slug, req: Pick<QuickReq, 'from' | 'to' | 'splice'>, q = ''): QuickOpt[] {
  const wf = wfOf(doc, wfId);
  const art = req.from?.artifact ?? req.to?.artifact;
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
    const blurb = uses.length ? `takes ${listPorts(takes) || 'nothing'} → ${listPorts(gives) || 'nothing'}` : a.description || 'Not used in a block yet';
    out.push({ key: `agent:${a.name}`, group: art && fits && uses.length ? `Takes ${art}` : 'Library agents', glyph: ENTITY.agent.glyph, hue: ENTITY.agent.hue, label: a.name, blurb, fits, kind: 'agent', agent: a.name });
  }
  const hasTrigger = wf?.steps.some((s) => s.kind === 'trigger');
  const kinds: StepKind[] = ['gate', 'check', 'script', 'workflow', 'end', 'agent', ...(hasTrigger || needIn ? [] : (['trigger'] as StepKind[]))];
  for (const k of kinds) {
    if (!ok(k)) continue;
    out.push({ key: `kind:${k}`, group: 'Blocks', glyph: STEP[k].glyph, hue: STEP[k].hue, label: k === 'workflow' ? 'Sub-workflow' : STEP[k].word, blurb: KIND_HINT[k] ?? '', fits: true, kind: k });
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

function QuickPopover({ req }: { req: QuickReq }) {
  const doc = useEditor((s) => s.doc);
  const wfId = useEditor(currentWorkflow);
  const [q, setQ] = useState('');
  const [i, setI] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const opts = useMemo(() => quickOptions(doc, wfId, req, q), [doc, wfId, req, q]);
  useEffect(() => input.current?.focus(), []);
  useEffect(() => setI(0), [q]);
  const close = () => useCanvasUi.getState().openQuick(null);

  const choose = (o: QuickOpt) => {
    close();
    const go = (opts: Parameters<typeof placeBlock>[1]) => placeBlock(o.kind, opts, req);
    if (o.kind === 'agent' && o.agent) go({ agent: o.agent });
    else pickFor(o.kind, go);
  };

  const wf = wfOf(doc, wfId);
  const nameOf = (id: Slug) => wf?.steps.find((s) => s.id === id)?.name ?? id;
  const conn = req.splice ? wf?.connections.find((c) => c.id === req.splice) : undefined;
  const title = conn
    ? `Put a block between "${nameOf(conn.from.step)}" and "${nameOf(conn.to.step)}"`
    : req.from
      ? `Add after "${nameOf(req.from.step)}"`
      : req.to
        ? `Add before "${nameOf(req.to.step)}"`
        : 'Add a block here';
  const art = req.from?.artifact ?? req.to?.artifact;

  // Keep the popover on screen.
  const [pos, setPos] = useState(req.screen);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ x: Math.max(8, Math.min(req.screen.x, innerWidth - r.width - 8)), y: Math.max(8, Math.min(req.screen.y, innerHeight - r.height - 8)) });
  }, [req.screen]);

  const groups = [...new Set(opts.map((o) => o.group))];
  return (
    <div className="fb-qa-scrim" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="fb-qa" ref={box} role="dialog" aria-label={title} style={{ left: pos.x, top: pos.y }}>
        <header>
          <div className="x-title">
            {title}
            {art ? (
              <span className="x-art">
                {' · '}
                {req.to ? 'gives' : 'takes'}{' '}
                <span className="x-g" style={{ color: ENTITY.artifact.hue }} aria-hidden>
                  {ENTITY.artifact.glyph}
                </span>{' '}
                {art}
              </span>
            ) : null}
          </div>
          <input
            ref={input}
            className="fb-input"
            placeholder="Type to filter"
            aria-label="Filter blocks and agents"
            aria-controls="fb-qa-list"
            aria-activedescendant={opts[i] ? `qa-${opts[i]!.key}` : undefined}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                close();
              }
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setI((n) => Math.min(n + 1, opts.length - 1));
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setI((n) => Math.max(n - 1, 0));
              }
              if (e.key === 'Enter' && opts[i]) choose(opts[i]!);
            }}
          />
        </header>
        <div className="x-list" id="fb-qa-list" role="listbox" aria-label="Blocks and agents">
          {groups.map((g) => (
            <div key={g} className="x-group" role="group" aria-label={g}>
              <div className="x-gh">{g}</div>
              {opts
                .filter((o) => o.group === g)
                .map((o) => {
                  const idx = opts.indexOf(o);
                  return (
                    <div
                      key={o.key}
                      id={`qa-${o.key}`}
                      role="option"
                      aria-selected={idx === i}
                      className={`x-opt${idx === i ? ' is-on' : ''}${o.fits ? '' : ' is-dim'}`}
                      onMouseEnter={() => setI(idx)}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => choose(o)}
                    >
                      <span className="x-g" style={{ color: o.hue }} aria-hidden>
                        {o.glyph}
                      </span>
                      <span className="x-l">{o.label}</span>
                      <span className="x-b">{o.blurb}</span>
                    </div>
                  );
                })}
            </div>
          ))}
          {!opts.length ? <div className="fb-empty">Nothing matches "{q}".</div> : null}
        </div>
        <footer>↑↓ move · Enter add and connect · Esc close</footer>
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
