/** The canvas's floating chrome: the tool rail (top left), the zoom bar with its ⋯ menu, and
 *  "n more" at the right edge. */
import { useReactFlow, useViewport } from '@xyflow/react';
import { useEffect, useRef, useState, type ButtonHTMLAttributes, type Ref } from 'react';
import { Popover } from '../ui/layer';
import { useMenuKeys } from '../ui/Menu';
import { editor, useEditor } from '../store/editor';
import { layoutStore, useLayout } from '../shell/layout';
import { RailTip } from '../shell/WorkflowNav';
import { editThen } from '../ui/editGate';
import { Icon } from '../ui/Icon';
import type { IconName } from '../ui/icons';
import { quickAfter } from './actions';
import { CANVAS_KEYS } from './keys';
import { CARD_W } from './layout';
import { view } from './ui';
import { SIDE } from './useFitView';

/** One icon button of the floating chrome. */
function Tool({ icon, label, onClick, on, text, tip, ref, ...rest }: { icon: IconName; label: string; onClick: () => void; on?: boolean; text?: string; tip?: boolean; ref?: Ref<HTMLButtonElement> } & Pick<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-haspopup' | 'aria-expanded'> & Partial<Record<`data-${string}`, string>>) {
  return (
    <button ref={ref} type="button" className={`x-tool${on ? ' is-on' : ''}`} aria-label={label} {...(tip ? { 'data-tip': label } : { title: label })} onClick={onClick} {...(on !== undefined ? { 'aria-pressed': on } : {})} {...rest}>
      <Icon name={icon} size={16} />
      {text ? <span className="sr">{text}</span> : null}
    </button>
  );
}

/** The one tool rail (top left): add a block, and the keyboard Outline. Each names itself in a
 *  tooltip on hover and focus (the sidebar rail's). */
export function ToolRail() {
  const left = useLayout((s) => s.left);
  const sel = useEditor((s) => s.ui.selection);
  const box = useRef<HTMLDivElement>(null);
  return (
    <div className="fb-lrail" role="toolbar" aria-label="Blocks and outline" aria-orientation="vertical" ref={box}>
      <Tool icon="add" label="Add a block" tip data-tab="blocks" onClick={() => editThen(() => quickAfter(sel?.kind === 'step' ? sel.id : undefined, railAnchor()))} />
      <Tool icon="outline" label="Outline" tip data-tab="outline" on={left === 'outline'} onClick={() => layoutStore.getState().openLeft(left === 'outline' ? null : 'outline')} />
      <RailTip nav={box} />
    </div>
  );
}

/** "n more" at the right edge when blocks run past it (the first view at READ on a narrow
 *  window): one quiet button that pans to the end of the flow. */
export function MoreRight({ clear }: { clear: () => { left: number; right: number; top: number; bottom: number; frame: DOMRect } | undefined }) {
  const rf = useReactFlow();
  const { x, y, zoom } = useViewport();
  const c = clear();
  if (!c) return null;
  const past = Object.entries(view.positions).filter(([id, p]) => rf.flowToScreenPosition({ x: p.x + (view.sizes.get(id)?.width ?? CARD_W), y: p.y }).x > c.right + 1);
  if (!past.length) return null;
  const go = () => {
    const end = Math.max(...Object.entries(view.positions).map(([id, p]) => p.x + (view.sizes.get(id)?.width ?? CARD_W))) + 24;
    const dx = rf.flowToScreenPosition({ x: end, y: 0 }).x - c.right;
    void rf.setViewport({ x: x - dx, y, zoom }, { duration: 250 });
  };
  // Under the flow, at the edge: clear of the cards the fade runs over.
  const under = Math.max(...Object.entries(view.positions).map(([id, p]) => rf.flowToScreenPosition({ x: p.x, y: p.y + (view.sizes.get(id)?.height ?? 60) }).y)) - c.frame.top + 8;
  return (
    <div className="fb-more-right" style={{ right: c.frame.right - c.right - SIDE / 2 }}>
      <button type="button" style={{ top: under }} onClick={go}>
        {past.length} more
        <Icon name="caret" size={14} />
      </button>
    </div>
  );
}

/** Where the rail's quick-add opens: beside the rail's "+". */
function railAnchor(): { x: number; y: number } | undefined {
  const r = document.querySelector('.fb-lrail [data-tab="blocks"]')?.getBoundingClientRect();
  return r ? { x: r.right + 8, y: r.top } : undefined;
}

/** The zoom bar: − % + fit, and ⋯ for the minimap, Tidy up and the keys. The menu and the keys
 *  card open in the top layer, above the Problems drawer and every panel (ADR-0053). */
export function CanvasToolbar({ fit, keysOpen, setKeysOpen }: { fit: () => void; keysOpen: boolean; setKeysOpen: (v: boolean) => void }) {
  const rf = useReactFlow();
  const { zoom } = useViewport();
  const minimap = useLayout((s) => s.minimap);
  const [more, setMore] = useState(false);
  const moreBtn = useRef<HTMLButtonElement>(null);
  // the menu and the keys card line up with the bar's left edge, over the canvas
  const bar = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLElement>(null);
  useEffect(() => {
    if (more) menu.current?.querySelector<HTMLElement>('[role="menuitem"], [role="menuitemcheckbox"]')?.focus();
  }, [more]);
  const keys = useMenuKeys(() => {
    setMore(false);
    moreBtn.current?.focus();
  });
  const item = (label: string, run: () => void, checked?: boolean) => (
    <button
      type="button"
      className="x-it"
      role={checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
      {...(checked !== undefined ? { 'aria-checked': checked } : {})}
      onClick={() => {
        setMore(false);
        run();
      }}
    >
      <span className="x-l">
        <span className="x-check" aria-hidden>
          {checked ? <Icon name="check" size={14} /> : null}
        </span>
        {label}
      </span>
    </button>
  );
  return (
    <div className="fb-ctools" role="toolbar" aria-label="Zoom" ref={bar}>
      <Tool icon="zoomOut" label="Zoom out" onClick={() => void rf.zoomOut({ duration: 150 })} />
      <button type="button" className="x-zoom" title="Zoom to 100%" aria-label={`Zoom ${Math.round(zoom * 100)}%: set to 100%`} onClick={() => void rf.zoomTo(1, { duration: 150 })}>
        {Math.round(zoom * 100)}%
      </button>
      <Tool icon="zoomIn" label="Zoom in" onClick={() => void rf.zoomIn({ duration: 150 })} />
      <Tool icon="fit" label="Fit the workflow in view" text="Fit" onClick={fit} />
      <Tool ref={moreBtn} icon="more" label="More" on={more || keysOpen} aria-haspopup="menu" aria-expanded={more} onClick={() => (keysOpen ? setKeysOpen(false) : setMore(!more))} />
      {more ? (
        <Popover ref={menu} anchor={bar} place={{ side: 'above', gap: 8 }} onDismiss={() => setMore(false)} className="fb-cmenu x-more" role="menu" aria-label="Canvas" onKeyDown={keys}>
          <div className="x-grp" role="group">
            {item('Minimap', () => layoutStore.getState().setMinimap(!minimap), minimap)}
            {item('Tidy up', () => editThen(() => editor().getState().setUi({ tidyTick: Date.now() })))}
            {item('Keys', () => setKeysOpen(true))}
          </div>
        </Popover>
      ) : null}
      {keysOpen ? (
        <Popover anchor={bar} returnTo={moreBtn} place={{ side: 'above', gap: 8 }} onDismiss={() => setKeysOpen(false)} className="fb-keys" role="dialog" aria-label="Canvas keys">
          <dl>
            {CANVAS_KEYS.map(([k, w]) => (
              <div key={k}>
                <dt>
                  <kbd>{k}</kbd>
                </dt>
                <dd>{w}</dd>
              </div>
            ))}
          </dl>
        </Popover>
      ) : null}
    </div>
  );
}
