/** Right-click menu on a block, a wire or empty canvas: the main actions, with their keys.
 *  Writes open the draft when the project is locked (editThen), like every write button. */
import type { Slug } from '@flowbench/schema';
import { useEffect, useRef } from 'react';
import { currentWorkflow, editor, useEditor } from '../store/editor';
import { wfOf } from '../store/ops';
import { editThen } from '../ui/editGate';
import { Icon } from '../ui/Icon';
import { WIRE } from '../ui/types';
import { copyStep, deleteConnection, deleteStep, duplicate, enterWorkflow, MOD, paste, quickAfter, quickOnWire, setWireKind } from './actions';
import { refHref } from './RefChip';
import { clipboard, useCanvasUi, view } from './ui';
import { useTrail } from '../shell/WorkflowNav';

interface Item {
  label: string;
  keys?: string;
  run: () => void;
  write?: boolean;
  danger?: boolean;
  on?: boolean;
}

export function ContextMenu() {
  const menu = useCanvasUi((s) => s.menu);
  if (!menu) return null;
  return <Menu key={`${menu.x},${menu.y}`} />;
}

function Menu() {
  const menu = useCanvasUi((s) => s.menu)!;
  const doc = useEditor((s) => s.doc);
  const wfId = useEditor(currentWorkflow);
  const trail = useTrail();
  const ref = useRef<HTMLDivElement>(null);
  const close = () => useCanvasUi.getState().openMenu(null);
  const wf = wfOf(doc, wfId);
  const t = menu.target;
  const items: Item[][] = [];

  if (t.kind === 'step') {
    const s = wf?.steps.find((x) => x.id === t.id);
    if (s) {
      const main = s.kind === 'agent' ? refHref('agent', s.agent) : s.kind === 'script' || s.kind === 'check' ? refHref('script', s.script) : undefined;
      items.push([
        { label: 'Show in the inspector', keys: 'Enter', run: () => editor().getState().select({ kind: 'step', id: s.id }) },
        ...(s.kind === 'workflow' && wfOf(doc, s.workflow) ? [{ label: 'Open the sub-workflow', keys: 'Enter ×2', run: () => enterWorkflow(s.workflow, trail) }] : []),
        ...(main ? [{ label: `Open ${s.kind === 'agent' ? 'agent' : 'script'} "${s.kind === 'agent' ? s.agent : (s as { script: string }).script}"`, run: () => (location.hash = main) }] : []),
      ]);
      items.push([
        ...(s.kind !== 'end' ? [{ label: 'Add a block after it…', keys: 'N', write: true, run: () => quickAfter(s.id, { x: menu.x, y: menu.y }) }] : []),
        ...(s.kind !== 'trigger' ? [{ label: 'Duplicate', keys: `${MOD}D`, write: true, run: () => duplicate(s.id) }] : []),
        { label: 'Copy', keys: `${MOD}C`, run: () => copyStep(s.id) },
      ]);
      items.push([{ label: 'Delete', keys: 'Del', write: true, danger: true, run: () => deleteStep(s.id) }]);
    }
  } else if (t.kind === 'connection') {
    const c = wf?.connections.find((x) => x.id === t.id);
    if (c) {
      items.push([{ label: 'Show in the inspector', keys: 'Enter', run: () => editor().getState().select({ kind: 'connection', id: c.id }) }]);
      if (c.kind !== 'loop') {
        items.push((['handoff', 'dispatch', 'message', 'after'] as const).map((k) => ({ label: WIRE[k].word, on: c.kind === k, write: true, run: () => setWireKind(c.id, k) })));
        items.push([{ label: 'Put a block on this wire…', write: true, run: () => quickOnWire(c.id, { x: menu.x, y: menu.y }) }]);
      }
      items.push([{ label: 'Delete', keys: 'Del', write: true, danger: true, run: () => deleteConnection(c.id) }]);
    }
  } else {
    const at = t.at;
    items.push([
      { label: 'Add a block here…', keys: 'N', write: true, run: () => useCanvasUi.getState().openQuick({ screen: { x: menu.x, y: menu.y }, at }) },
      ...(clipboard.clip ? [{ label: 'Paste', keys: `${MOD}V`, write: true, run: () => paste(at) }] : []),
    ]);
    items.push([
      { label: 'Tidy up', write: true, run: () => editor().getState().setUi({ tidyTick: Date.now() }) },
      { label: 'Fit the workflow in view', keys: '⇧1', run: () => editor().getState().setUi({ fitTick: Date.now() }) },
    ]);
  }

  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[role="menuitem"], [role="menuitemradio"]')?.focus();
    const away = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && close();
    window.addEventListener('mousedown', away, true);
    return () => window.removeEventListener('mousedown', away, true);
  }, []);

  const onKey = (e: React.KeyboardEvent) => {
    const all = [...(ref.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])];
    const i = all.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      all[(i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus();
    } else if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };

  const left = Math.min(menu.x, innerWidth - 248);
  const top = Math.min(menu.y, innerHeight - 40 - items.flat().length * 32);
  return (
    <div className="fb-cmenu" role="menu" aria-label="Canvas actions" ref={ref} style={{ left, top }} onKeyDown={onKey} onContextMenu={(e) => e.preventDefault()}>
      {items
        .filter((g) => g.length)
        .map((g, gi) => (
          <div key={gi} className="x-grp" role="group">
            {g.map((it) => (
              <button
                key={it.label}
                type="button"
                role={it.on !== undefined ? 'menuitemradio' : 'menuitem'}
                {...(it.on !== undefined ? { 'aria-checked': it.on } : {})}
                className={`x-it${it.danger ? ' is-danger' : ''}${it.on ? ' is-on' : ''}`}
                onClick={() => {
                  close();
                  if (it.write) editThen(it.run);
                  else it.run();
                }}
              >
                <span className="x-l">
                  {it.on !== undefined ? <span className="x-check" aria-hidden>{it.on ? <Icon name="check" size={14} /> : null}</span> : null}
                  {it.label}
                </span>
                {it.keys ? <kbd>{it.keys}</kbd> : null}
              </button>
            ))}
          </div>
        ))}
    </div>
  );
}

/** Opens the menu for a right-click on the canvas. */
export function openMenuAt(e: { clientX: number; clientY: number; preventDefault: () => void }, target: { kind: 'step' | 'connection'; id: Slug } | { kind: 'pane' }): void {
  e.preventDefault();
  const at = view.pointer ?? view.centre();
  useCanvasUi.getState().openMenu({ x: e.clientX, y: e.clientY, target: target.kind === 'pane' ? { kind: 'pane', at } : target });
}
