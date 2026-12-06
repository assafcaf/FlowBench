/**
 * The page's overlays live in the browser's top layer (ADR-0053). Two primitives, and nothing
 * else in the app opens over the page:
 *
 * - `Popover`: a menu, a flyout, a tooltip, a toast. An HTML popover (`popover="manual"`), shown
 *   on mount and hidden on unmount, so React state alone says whether it is open. It lines up
 *   with an anchor (a trigger or a point) by `place()`, and stays in the window.
 * - `Modal`: a dialog. A `<dialog>` opened with `showModal()`: the page under it is inert, Escape
 *   closes it, focus returns to where it was.
 *
 * Both render above everything in the page, in the order they opened: no z-index, no portal, no
 * clipping by a scroll box. Why `manual` and not `auto` popovers: an `auto` popover closes every
 * other `auto` popover that is not its ancestor, and `showModal()` closes them all; a tooltip or
 * a toast would close the menu under it. Dismissal is ours instead, and it is one rule for all:
 * a press outside the layer and its anchor, or Escape, closes the topmost dismissible layer.
 * Layers opened after it (a picker over a menu, a dialog over a flyout) count as inside it.
 */
import { useLayoutEffect, useRef, type HTMLAttributes, type ReactNode, type Ref, type RefObject } from 'react';

/* ───────── placement (pure) ───────── */

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
export interface Size {
  width: number;
  height: number;
}
export interface Placement {
  /** Which side of the anchor the layer opens on; it flips to the other side when that one has no room. */
  side?: 'below' | 'above' | 'right' | 'left';
  /** Which edge of the anchor it lines up with, along that side. */
  align?: 'start' | 'end' | 'center';
  /** Space between the anchor and the layer, in px. */
  gap?: number;
}

/** Space kept between a layer and the window's edge, in px. */
export const EDGE = 8;

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(v, hi));

/** Where a layer of `size` goes beside `anchor` in a window of `view`: on the asked side when it
 *  fits, else on the opposite side when that fits, else the asked side; then moved inside the
 *  window (EDGE from each edge; a layer larger than the window keeps its top-left inside). */
export function place(anchor: Box, size: Size, view: Size, p: Placement = {}): { left: number; top: number } {
  const side = p.side ?? 'below';
  const align = p.align ?? 'start';
  const gap = p.gap ?? 4;
  const vertical = side === 'below' || side === 'above';
  // along the side: which edge lines up
  const along = (lo: number, hi: number, len: number): number => (align === 'start' ? lo : align === 'end' ? hi - len : lo + (hi - lo - len) / 2);
  // across the side: the asked side, or the opposite one when only that has room
  const across = (before: number, after: number, len: number, room: number, wantAfter: boolean): number => {
    const a = after + gap;
    const b = before - gap - len;
    const fitsA = a + len <= room - EDGE;
    const fitsB = b >= EDGE;
    if (wantAfter) return !fitsA && fitsB ? b : a;
    return !fitsB && fitsA ? a : b;
  };
  const left = vertical ? along(anchor.left, anchor.right, size.width) : across(anchor.left, anchor.right, size.width, view.width, side === 'right');
  const top = vertical ? across(anchor.top, anchor.bottom, size.height, view.height, side === 'below') : along(anchor.top, anchor.bottom, size.height);
  return {
    left: clamp(left, EDGE, Math.max(EDGE, view.width - EDGE - size.width)),
    top: clamp(top, EDGE, Math.max(EDGE, view.height - EDGE - size.height)),
  };
}

/* ───────── the stack of dismissible layers ───────── */

/** Open layers that close on an outside press or Escape, oldest first. Tooltips and toasts are not here. */
const stack: HTMLElement[] = [];
const above = (el: HTMLElement): HTMLElement[] => stack.slice(stack.indexOf(el) + 1);
/** True when `el` is the topmost dismissible layer. */
export const isTopLayer = (el: HTMLElement): boolean => stack[stack.length - 1] === el;

/** An anchor: an element (a trigger) or a point on the screen (where a right-click was). */
export type Anchor = RefObject<Element | null> | { x: number; y: number };
const anchorEl = (a: Anchor | undefined): Element | null => (a && 'current' in a ? a.current : null);
function anchorBox(a: Anchor): Box | undefined {
  if ('current' in a) return a.current?.getBoundingClientRect();
  return { left: a.x, right: a.x, top: a.y, bottom: a.y };
}

function setRefs<T>(el: T | null, ...refs: Array<Ref<T> | undefined>): void {
  for (const r of refs) {
    if (typeof r === 'function') r(el);
    else if (r) r.current = el;
  }
}

/* ───────── Popover ───────── */

type PopoverTag = 'div' | 'ul';
export type PopoverProps = Omit<HTMLAttributes<HTMLElement>, 'popover'> & {
  /** What it lines up with, and what a press may hit without closing it (its trigger). */
  anchor?: Anchor;
  /** Where it goes beside the anchor; "css" when its own rule places it (a full-height flyout). */
  place?: Placement | 'css';
  /** Called on a press outside the layer and its anchor, and on Escape (focus then returns to the
   *  anchor). Leave it out for a layer that never takes input (a tooltip, a toast). */
  onDismiss?: () => void;
  /** Where focus goes back on Escape when that is not the anchor (an anchor that is not a control). */
  returnTo?: RefObject<HTMLElement | null>;
  as?: PopoverTag;
  ref?: Ref<HTMLElement>;
  children?: ReactNode;
};

export function Popover({ anchor, place: placement, onDismiss, returnTo, as: Tag = 'div', ref, children, ...rest }: PopoverProps) {
  const own = useRef<HTMLElement | null>(null);
  // the latest props, read by the listeners the effect adds once
  const live = useRef({ anchor, placement, onDismiss, returnTo });
  live.current = { anchor, placement, onDismiss, returnTo };
  const dismissible = onDismiss !== undefined;
  // placed again after every render, so a new anchor or new content is followed
  const putNow = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => putNow.current?.());

  useLayoutEffect(() => {
    const el = own.current;
    if (!el) return;
    el.showPopover();
    const put = () => {
      const a = live.current.anchor;
      const p = live.current.placement;
      if (!a || p === 'css') return;
      const box = anchorBox(a);
      if (!box) return;
      const at = place(box, { width: el.offsetWidth, height: el.offsetHeight }, { width: window.innerWidth, height: window.innerHeight }, p);
      el.style.left = `${at.left}px`;
      el.style.top = `${at.top}px`;
    };
    put();
    putNow.current = put;
    const grow = new ResizeObserver(put);
    grow.observe(el);
    window.addEventListener('resize', put);
    window.addEventListener('scroll', put, true);
    const off = () => {
      putNow.current = undefined;
      grow.disconnect();
      window.removeEventListener('resize', put);
      window.removeEventListener('scroll', put, true);
      if (el.matches(':popover-open')) el.hidePopover();
    };
    if (!dismissible) return off;

    stack.push(el);
    const outside = (t: Node): boolean => !el.contains(t) && !anchorEl(live.current.anchor)?.contains(t) && !above(el).some((l) => l.contains(t));
    const press = (e: PointerEvent) => {
      if (e.target instanceof Node && outside(e.target)) live.current.onDismiss?.();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || !isTopLayer(el)) return;
      e.preventDefault(); // also keeps a dialog under it open (its close request is skipped)
      const back = live.current.returnTo?.current ?? anchorEl(live.current.anchor);
      live.current.onDismiss?.();
      if (back instanceof HTMLElement && (el.contains(document.activeElement) || document.activeElement === document.body)) back.focus();
    };
    document.addEventListener('pointerdown', press, true);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', press, true);
      document.removeEventListener('keydown', key);
      stack.splice(stack.indexOf(el), 1);
      off();
    };
    // Shown once per mount: a layer that should move to another anchor is mounted again (a key).
  }, [dismissible]);

  return (
    <Tag ref={(el: HTMLElement | null) => setRefs(el, own, ref)} popover="manual" {...rest}>
      {children}
    </Tag>
  );
}

/* ───────── Modal ───────── */

export type ModalProps = Omit<HTMLAttributes<HTMLDialogElement>, 'onClose'> & {
  /** Called when the dialog closes itself: Escape, or a press on the backdrop. */
  onClose: () => void;
  /** Open beside this point instead of centred, over a clear backdrop (a quick-add at the pointer). */
  at?: { x: number; y: number };
  ref?: Ref<HTMLDialogElement>;
  children?: ReactNode;
};

export function Modal({ onClose, at, ref, className, children, onMouseDown, ...rest }: ModalProps) {
  const own = useRef<HTMLDialogElement | null>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const point = useRef(at);
  point.current = at;

  useLayoutEffect(() => {
    const dlg = own.current;
    if (!dlg) return;
    dlg.showModal();
    stack.push(dlg);
    const put = () => {
      const p = point.current;
      if (!p) return;
      const xy = place({ left: p.x, right: p.x, top: p.y, bottom: p.y }, { width: dlg.offsetWidth, height: dlg.offsetHeight }, { width: window.innerWidth, height: window.innerHeight }, { gap: 0 });
      dlg.style.left = `${xy.left}px`;
      dlg.style.top = `${xy.top}px`;
    };
    put();
    const grow = new ResizeObserver(put);
    grow.observe(dlg);
    // The browser closes the dialog on Escape (its close request); the app's state follows. The
    // close event comes a task later: one from an earlier close() of this element (React's strict
    // remount closes and opens it again) finds it open, and is not a close.
    let leaving = false;
    const closed = () => {
      if (!leaving && !dlg.open) close.current();
    };
    dlg.addEventListener('close', closed);
    return () => {
      leaving = true;
      grow.disconnect();
      dlg.removeEventListener('close', closed);
      stack.splice(stack.indexOf(dlg), 1);
      // closed before React removes it, so the browser returns focus to where it was
      if (dlg.open) dlg.close();
    };
  }, []);

  return (
    <dialog
      ref={(el) => setRefs(el, own, ref)}
      className={['fb-dialog', at ? 'is-at' : '', className ?? ''].filter(Boolean).join(' ')}
      onMouseDown={(e) => {
        onMouseDown?.(e);
        // the backdrop is the dialog itself, outside its box
        const d = e.currentTarget;
        if (e.target !== d) return;
        const r = d.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close.current();
      }}
      {...rest}
    >
      {children}
    </dialog>
  );
}
