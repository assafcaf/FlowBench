/**
 * Workflows in the sidebar, each listed once. Expanded: the workflows people start (black
 * monogram; a stacked one also runs as a block somewhere), then "Sub-workflows" that only run
 * as a block (white), the open one highlighted, a problem badge per row. Folded to icons: one
 * "Workflows" button wearing the open workflow's monogram, which opens a flyout with the same
 * lists. Keyboard: Enter/Space opens, Escape closes and returns focus, ↑/↓ move between rows.
 */
import type { Slug } from '@flowbench/schema';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as RKeyboardEvent, type ReactNode, type RefObject } from 'react';
import { currentWorkflow, useEditor } from '../store/editor';
import { trailTo } from '../store/ops';
import { workflowHref } from '../store/route';
import { useDiagnostics } from '../validate/diagnostics';
import { monogram, problemsByWorkflow, trailFor, isStarted, workflowForest, type ForestNode } from './wfTree';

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

const list = (names: string[]) => (names.length > 2 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names.join(' and '));

/** The two lists (sidebar and flyout share them): workflows people start, then sub-workflows. */
function Tree({ onPick, autoFocus }: { onPick?: () => void; autoFocus?: boolean }) {
  const doc = useEditor((s) => s.doc);
  const onWorkflow = useEditor((s) => s.route.screen === 'workflow');
  const trail = useTrail();
  const forest = useMemo(() => workflowForest(doc), [doc]);
  const nameOf = (id: Slug) => doc.workflows.find((w) => w.id === id)?.name ?? id;
  const probs = problemsByWorkflow(useDiagnostics());
  const box = useRef<HTMLUListElement>(null);
  const current = onWorkflow ? trail[trail.length - 1] : undefined;
  const ns = doc.harness.namespace ?? '';

  useEffect(() => {
    if (!autoFocus) return;
    const el = box.current?.querySelector<HTMLAnchorElement>('a[aria-current="page"]') ?? box.current?.querySelector<HTMLAnchorElement>('a');
    el?.focus();
  }, [autoFocus]);

  const onKey = (e: RKeyboardEvent<HTMLUListElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const links = [...(box.current?.querySelectorAll<HTMLAnchorElement>('a.x-wf') ?? [])];
    const i = links.indexOf(document.activeElement as HTMLAnchorElement);
    if (i < 0) return;
    e.preventDefault();
    links[Math.min(links.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus();
  };

  // The open workflow is marked where the route's path reaches it (else at its first place).
  const trailKey = trail.join('/');
  const firstAt = new Map<Slug, string>();
  const mark = (n: ForestNode) => {
    if (!firstAt.has(n.id)) firstAt.set(n.id, n.path.join('/'));
    n.children.forEach(mark);
  };
  forest.roots.forEach(mark);
  forest.unused.forEach(mark);
  const hereKey = current ? ([...forest.roots, ...forest.unused].some(function has(n): boolean { return n.path.join('/') === trailKey || n.children.some(has); }) ? trailKey : firstAt.get(current)) : undefined;

  const row = (n: ForestNode): ReactNode => {
    const key = n.path.join('/');
    const isHere = key === hereKey;
    const p = probs.get(n.id) ?? { errors: 0, warnings: 0 };
    const block = n.usedIn.length > 0;
    const others = n.depth > 0 ? n.usedIn.filter((x) => x !== nameOf(n.path[n.path.length - 2]!)) : n.usedIn;
    const how = n.started
      ? `${n.commands.length ? `Started with ${n.commands.map((c) => '/' + ns + c).join(', ')}` : 'No Trigger yet'}${block ? `; also runs as a block in ${list(n.usedIn)}` : ''}`
      : block
        ? `Runs as a block in ${list(n.usedIn)}`
        : 'Not used by any workflow, so it never runs';
    return (
      <li key={key} className="x-node" role="treeitem" aria-expanded={n.children.length ? true : undefined}>
        <div className={`x-row${isHere ? ' is-on' : ''}`} style={{ paddingLeft: n.depth * 14 }}>
          <a className="x-wf" href={workflowHref(n.id, n.path.slice(0, -1))} aria-current={isHere ? 'page' : undefined} onClick={() => onPick?.()} title={`${n.name} · ${how}`}>
            {n.depth ? (
              <span className="x-elbow" aria-hidden>
                └
              </span>
            ) : null}
            <span className={`x-mono${n.started ? ' is-root' : ''}${n.started && block ? ' is-shared' : ''}`} aria-hidden>
              {monogram(n.name)}
            </span>
            <span className="x-t">{n.name}</span>
            <span className="sr">, {how}</span>
            {n.depth > 0 && others.length ? (
              <span className="x-also" title={`Also runs as a block in ${list(others)}`}>
                +{others.length}
              </span>
            ) : null}
            {!n.started && !block ? (
              <span className="x-idle" aria-hidden title="Not used by any workflow">
                unused
              </span>
            ) : null}
            {n.cycle ? (
              <span className="x-idle" title="This workflow contains itself">
                loop
              </span>
            ) : null}
            <Badge {...p} />
          </a>
        </div>
        {n.children.length ? (
          <ul className="x-kids" role="group">
            {n.children.map(row)}
          </ul>
        ) : null}
      </li>
    );
  };

  return (
    <ul className="fb-wftree" ref={box} onKeyDown={onKey} aria-label="Workflows" role="tree">
      {forest.roots.map(row)}
      {forest.unused.length ? (
        <>
          <li className="x-sub" title="Sub-workflows that no workflow uses as a block, so they never run">
            Not used
          </li>
          {forest.unused.map(row)}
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
          <span className={`x-mono${isStarted(doc, cur.id) ? ' is-root' : ''}`} aria-hidden>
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
