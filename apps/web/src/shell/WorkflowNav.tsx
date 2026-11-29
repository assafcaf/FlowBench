/**
 * Workflows in the sidebar. Expanded: a collapsible tree (root, then each nested workflow under
 * the parent whose Workflow block uses it), the open one highlighted, a problem badge per row.
 * Folded to icons: one "Workflows" button wearing the open workflow's monogram, which opens a
 * flyout with the same tree, names visible. Keyboard: Enter/Space opens, Escape closes and
 * returns focus, ↑/↓ move between rows, ←/→ fold and unfold.
 */
import type { Slug } from '@flowbench/schema';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as RKeyboardEvent, type RefObject, type CSSProperties } from 'react';
import { currentWorkflow, useEditor } from '../store/editor';
import { trailTo } from '../store/ops';
import { workflowHref } from '../store/route';
import { useDiagnostics } from '../validate/diagnostics';
import { monogram, problemsByWorkflow, trailFor, workflowTree, type WfNode } from './wfTree';

const key = (n: WfNode) => n.path.join('/');

/** The path the canvas shows for the current route (also the breadcrumb's). */
export function useTrail(): Slug[] {
  const doc = useEditor((s) => s.doc);
  const route = useEditor((s) => s.route);
  const wfId = useEditor(currentWorkflow);
  return useMemo(() => trailFor(doc, wfId, route.screen === 'workflow' ? route.via : undefined, trailTo), [doc, wfId, route]);
}

function Badge({ errors, warnings }: { errors: number; warnings: number }) {
  if (errors)
    return (
      <span className="x-pb is-err" title={`${errors} error${errors > 1 ? 's' : ''}`} aria-label={`${errors} error${errors > 1 ? 's' : ''}`}>
        ✗ {errors}
      </span>
    );
  if (warnings)
    return (
      <span className="x-pb is-warn" title={`${warnings} warning${warnings > 1 ? 's' : ''}`} aria-label={`${warnings} warning${warnings > 1 ? 's' : ''}`}>
        ! {warnings}
      </span>
    );
  return null;
}

/** The tree itself (sidebar and flyout share it). */
function Tree({ onPick, autoFocus }: { onPick?: () => void; autoFocus?: boolean }) {
  const doc = useEditor((s) => s.doc);
  const onWorkflow = useEditor((s) => s.route.screen === 'workflow');
  const trail = useTrail();
  const tree = useMemo(() => workflowTree(doc), [doc]);
  const probs = problemsByWorkflow(useDiagnostics());
  const [folded, setFolded] = useState<Set<string>>(() => new Set());
  const box = useRef<HTMLUListElement>(null);
  const here = trail.join('/');
  const current = trail[trail.length - 1];

  useEffect(() => {
    if (!autoFocus) return;
    const el = box.current?.querySelector<HTMLAnchorElement>('a[aria-current="page"]') ?? box.current?.querySelector<HTMLAnchorElement>('a');
    el?.focus();
  }, [autoFocus]);

  const toggle = (k: string, open?: boolean) =>
    setFolded((f) => {
      const n = new Set(f);
      if (open ?? n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });

  const onKey = (e: RKeyboardEvent<HTMLUListElement>) => {
    const links = [...(box.current?.querySelectorAll<HTMLAnchorElement>('a.x-wf') ?? [])];
    const i = links.indexOf(document.activeElement as HTMLAnchorElement);
    if (i < 0) return;
    const li = links[i]!.closest<HTMLElement>('[data-key]');
    const k = li?.dataset.key;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      links[Math.min(links.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus();
    } else if (e.key === 'ArrowRight' && k && li?.dataset.kids) toggle(k, true);
    else if (e.key === 'ArrowLeft' && k) {
      if (li?.dataset.kids && !folded.has(k)) toggle(k, false);
      else li?.parentElement?.closest('[data-key]')?.querySelector<HTMLAnchorElement>('a.x-wf')?.focus();
    }
  };

  const row = (n: WfNode) => {
    const k = key(n);
    const kids = n.children.length > 0;
    const open = kids && !folded.has(k);
    const isHere = onWorkflow && k === here;
    const elsewhere = onWorkflow && !isHere && n.id === current;
    const onPath = onWorkflow && !isHere && here.startsWith(k + '/');
    const p = probs.get(n.id) ?? { errors: 0, warnings: 0 };
    const shared = n.usedIn.length > 1;
    return (
      <li key={k} data-key={k} data-kids={kids ? '1' : undefined} className="x-node" style={n.depth ? ({ '--gx': `${n.depth * 11 - 2}px` } as CSSProperties) : undefined}>
        <div className={`x-row${isHere ? ' is-on' : onPath ? ' is-path' : elsewhere ? ' is-also' : ''}`} style={{ paddingLeft: 2 + n.depth * 11 }}>
          {kids ? (
            <button type="button" className="x-tog" aria-expanded={open} aria-label={`${open ? 'Fold' : 'Unfold'} ${n.name}`} tabIndex={-1} onClick={() => toggle(k)}>
              {open ? '▾' : '▸'}
            </button>
          ) : (
            <span className="x-tog" aria-hidden />
          )}
          <a
            className="x-wf"
            href={workflowHref(n.id, n.path.slice(0, -1))}
            aria-current={isHere ? 'page' : undefined}
            onClick={() => onPick?.()}
            title={n.depth ? `${n.name} · inside ${n.path.slice(0, -1).map((id) => doc.workflows.find((w) => w.id === id)?.name ?? id).join(' › ')}${shared ? ` · used in ${n.usedIn.length} workflows: ${n.usedIn.join(', ')}` : ''}` : `${n.name} · the root workflow`}
          >
            <span className={`x-mono${n.depth ? '' : ' is-root'}${shared ? ' is-shared' : ''}`} aria-hidden>
              {monogram(n.name)}
            </span>
            <span className="x-t">{n.name}</span>
            {n.cycle ? (
              <span className="x-pb is-err" title="This workflow contains itself" aria-label="contains itself">
                ↺
              </span>
            ) : null}
            {shared ? (
              <span className="sr">, used in {n.usedIn.length} workflows</span>
            ) : null}
            <Badge {...p} />
          </a>
        </div>
        {open ? (
          <ul role="group" className="x-kids">
            {n.children.map(row)}
          </ul>
        ) : null}
      </li>
    );
  };

  return (
    <ul className="fb-wftree" ref={box} onKeyDown={onKey} aria-label="Workflows">
      {tree.root ? row(tree.root) : null}
      {tree.unused.length ? (
        <>
          <li className="x-sub" aria-hidden>
            Not used by any workflow
          </li>
          {tree.unused.map(row)}
        </>
      ) : null}
    </ul>
  );
}

/** Expanded sidebar: header + tree. */
export function WorkflowTreeGroup() {
  return (
    <div className="x-group">
      <div className="x-gh">Workflows</div>
      <Tree />
    </div>
  );
}

/** Folded sidebar: one button with the open workflow's monogram; it opens the tree in a flyout. */
export function WorkflowFlyout() {
  const doc = useEditor((s) => s.doc);
  const route = useEditor((s) => s.route);
  const trail = useTrail();
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const probs = problemsByWorkflow(useDiagnostics());
  const errs = [...probs.values()].reduce((a, p) => a + p.errors, 0);
  const onWf = route.screen === 'workflow';
  const cur = doc.workflows.find((w) => w.id === trail[trail.length - 1]);
  const label = `Workflows${onWf && cur ? `: ${trail.map((id) => doc.workflows.find((w) => w.id === id)?.name ?? id).join(' › ')}` : ''}${errs ? ` · ${errs} error${errs > 1 ? 's' : ''}` : ''}`;

  useEffect(() => setOpen(false), [route]);
  useEffect(() => {
    if (!open) return;
    const r = btn.current?.getBoundingClientRect();
    if (r) setTop(Math.max(8, Math.min(r.top, window.innerHeight - 360)));
    const down = (e: PointerEvent) => {
      if (!pop.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
      btn.current?.focus();
    };
    document.addEventListener('pointerdown', down);
    window.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('pointerdown', down);
      window.removeEventListener('keydown', key, true);
    };
  }, [open]);

  return (
    <div className="x-group">
      <button
        ref={btn}
        type="button"
        className={`x-item fb-wfbtn${onWf ? ' is-on' : ''}${open ? ' is-open' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={label}
        data-tip={label}
        onClick={() => setOpen(!open)}
      >
        <span className="x-g" aria-hidden>
          ⧉
        </span>
        {onWf && cur ? (
          <span className={`x-mono${trail.length > 1 ? '' : ' is-root'}`} aria-hidden>
            {monogram(cur.name)}
          </span>
        ) : null}
        {errs ? <span className="x-dot" aria-hidden /> : null}
      </button>
      {onWf && trail.length > 1 ? (
        <span className="fb-wfdepth" aria-hidden data-label title={`${trail.length - 1} level${trail.length > 2 ? 's' : ''} deep`}>
          {trail.slice(1).map((id) => (
            <i key={id} />
          ))}
        </span>
      ) : null}
      {open ? (
        <div ref={pop} className="fb-wfpop" role="dialog" aria-label="Workflows" style={{ top }}>
          <div className="x-ph">Workflows</div>
          <Tree onPick={() => setOpen(false)} autoFocus />
        </div>
      ) : null}
    </div>
  );
}

/** Tooltip for the folded sidebar's icons: shows on hover and on keyboard focus. */
export function RailTip({ nav }: { nav: RefObject<HTMLElement | null> }) {
  const [tip, setTip] = useState<{ text: string; top: number; left: number } | null>(null);
  useEffect(() => {
    const el = nav.current;
    if (!el) return;
    const show = (e: Event) => {
      const t = (e.target as HTMLElement).closest<HTMLElement>('[data-tip]');
      if (!t || !el.contains(t)) return setTip(null);
      const r = t.getBoundingClientRect();
      setTip({ text: t.dataset.tip!, top: r.top + r.height / 2, left: r.right + 8 });
    };
    const hide = () => setTip(null);
    el.addEventListener('pointerover', show);
    el.addEventListener('focusin', show);
    el.addEventListener('pointerleave', hide);
    el.addEventListener('focusout', hide);
    el.addEventListener('click', hide);
    return () => {
      el.removeEventListener('pointerover', show);
      el.removeEventListener('focusin', show);
      el.removeEventListener('pointerleave', hide);
      el.removeEventListener('focusout', hide);
      el.removeEventListener('click', hide);
    };
  }, [nav]);
  if (!tip) return null;
  return (
    <div className="fb-railtip" role="tooltip" style={{ top: tip.top, left: tip.left }}>
      {tip.text}
    </div>
  );
}
