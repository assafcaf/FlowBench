/**
 * The canvas's view policy (round 4, canvas F1/F2): the clear area nothing floats over, Fit,
 * the first view, the least pan that reveals a block, and putting the view back after a hidden
 * selection closes. Used by the canvas; no visual change from when it lived there.
 */
import type { Slug } from '@flowbench/schema';
import { useReactFlow, type Viewport } from '@xyflow/react';
import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { useEditor } from '../store/editor';
import type { BlockNode as BlockNodeT, WireEdge } from './derive';
import { CARD_W } from './layout';

/** Fit never goes below this; past it the cards switch to their far view (name and kind). */
export const MIN_FIT = 0.4;
/** Below this zoom the cards drop what they use, which would be under 9 px. */
export const FAR = 0.62;
/** The first view never opens below this (names ≥ 12.7 px, agents ≥ 11 px); from here up the
 *  wires name what they carry at rest. */
export const READ = 0.85;
/** Room the floating chrome takes: the zoom bar and status (bottom); the tool rail (top left) is
 *  cleared by keeping the flow below it. */
export const TOP = 24;
export const BOTTOM = 64;
export const SIDE = 24;
/** The tool rail's bottom edge (canvas px): a flow that starts left of it stays under it. */
export const RAIL_BOTTOM = 96;

/** The clear area, a reveal and Fit for the canvas in `wrap`, with the effects that run them:
 *  fit once per workflow, on the Fit tick and when the drawer opens or closes; reveal a block
 *  asked for (focus) and a selection the inspector hides. */
export function useFitView(wrap: RefObject<HTMLDivElement | null>, nodes: BlockNodeT[], edges: WireEdge[], wfId: Slug) {
  const rf = useReactFlow();
  const selection = useEditor((s) => s.ui.selection);
  const drawer = useEditor((s) => s.ui.drawer);
  const focus = useEditor((s) => s.ui.focus);
  const fitTick = useEditor((s) => s.ui.fitTick);

  /** The part of the canvas nothing floats over (client px): inside the side margins, under the
   *  top, over the zoom bar (or the drawer), left of the inspector when it is open. */
  const clearArea = useCallback(() => {
    const el = wrap.current;
    if (!el) return undefined;
    const r = el.getBoundingClientRect();
    const dock = el.parentElement?.querySelector<HTMLElement>('.fb-idock');
    const dh = el.querySelector<HTMLElement>('.fb-drawer')?.offsetHeight ?? 0;
    // Layout box, not the sliding one: the panel may still be moving in.
    const right = dock && dock.offsetTop < r.height / 2 ? r.left + dock.offsetLeft - SIDE / 2 : r.right - SIDE / 2;
    return { left: r.left + SIDE / 2, top: r.top + TOP, right, bottom: r.bottom - (dh ? dh + 76 : BOTTOM), frame: r };
  }, []);

  /** Pans the least that brings a flow box fully into the clear area (no zoom change). Returns the
   *  viewport it left, or null when it did not move. */
  const reveal = useCallback(
    (p: { x: number; y: number }, w: number, h: number, duration = 200): Viewport | null => {
      const c = clearArea();
      if (!c) return null;
      const a = rf.flowToScreenPosition(p);
      const b = rf.flowToScreenPosition({ x: p.x + w, y: p.y + h });
      const dx = a.x < c.left ? c.left - a.x : b.x > c.right ? Math.max(c.right - b.x, c.left - a.x) : 0;
      const dy = a.y < c.top ? c.top - a.y : b.y > c.bottom ? Math.max(c.bottom - b.y, c.top - a.y) : 0;
      if (!dx && !dy) return null;
      const vp = rf.getViewport();
      void rf.setViewport({ ...vp, x: vp.x + dx, y: vp.y + dy }, { duration });
      return vp;
    },
    [rf, clearArea],
  );

  /**
   * Fit (round 4, canvas F1): the whole flow at most 1:1, in the clear area (the inspector's strip
   * is left out when it is open). The first view never goes under READ: a flow that does not fit
   * there opens at READ anchored on the Trigger, and "n more" at the right edge says what is past
   * it. The row sits in the upper part of the canvas, never mid-height under a field of empty.
   */
  const fit = useCallback(
    (first = false) => {
      const el = wrap.current;
      const c = clearArea();
      if (!el || !c || !nodes.length) return;
      const r = el.getBoundingClientRect();
      const xs = nodes.map((n) => n.position.x);
      const ys = nodes.map((n) => n.position.y);
      const ws = nodes.map((n) => n.position.x + (n.measured?.width ?? CARD_W));
      const hs = nodes.map((n) => n.position.y + (n.measured?.height ?? 60));
      const arounds = edges.map((e) => e.data?.around).filter((v): v is number => v !== undefined);
      // Wires leave a block's right edge and come back round: their stubs count as part of the flow.
      const stub = edges.some((e) => e.data?.around !== undefined) ? 24 : 12;
      const b = { x: Math.min(...xs) - stub, y: Math.min(...ys, ...arounds.map((v) => v - 14)), x2: Math.max(...ws) + stub, y2: Math.max(...hs, ...arounds.map((v) => v + 14)) };
      const W = c.right - c.left - SIDE;
      const H = c.bottom - c.top - SIDE;
      const whole = Math.max(MIN_FIT, Math.min(1, W / (b.x2 - b.x), H / (b.y2 - b.y)));
      const z = first ? Math.max(whole, READ) : whole;
      const fits = (b.x2 - b.x) * z <= W + 1;
      // Fits: centred across. Does not: the Trigger at the left edge, the rest a pan away.
      const left = c.left - r.left + SIDE / 2 + (fits ? (W - (b.x2 - b.x) * z) / 2 : 0);
      // Upper part of the canvas: a third of the spare height above, and clear of the tool rail.
      const spare = Math.max(0, H - (b.y2 - b.y) * z);
      const top = Math.max(c.top - r.top + SIDE / 2 + spare / 3, left < 64 ? RAIL_BOTTOM : 0);
      void rf.setViewport({ zoom: z, x: left - b.x * z, y: top - b.y * z }, { duration: 0 });
    },
    [nodes, edges, rf, clearArea],
  );

  // Fit once per workflow, after the first measurement.
  const fitted = useRef<string>('');
  const allMeasured = nodes.length > 0 && nodes.every((n) => n.measured?.width);
  useEffect(() => {
    if (allMeasured && fitted.current !== wfId) {
      fitted.current = wfId;
      fit(true);
    }
  }, [allMeasured, wfId, fit]);
  useEffect(() => {
    if (fitTick) fit();
  }, [fitTick]);
  // Opening the drawer keeps the flow in the space above it.
  const drawerSeen = useRef(drawer);
  useEffect(() => {
    if (drawerSeen.current === drawer) return;
    drawerSeen.current = drawer;
    fit();
  }, [drawer, fit]);

  // Bring a block into view when asked (new block, Validate drawer, Outline): the least pan that
  // shows it whole, clear of the panels; the zoom stays.
  useEffect(() => {
    if (!focus) return;
    // Two frames: a new block is measured and the inspector it opens is laid out by then.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const n = rf.getNode(focus.step);
        if (n) reveal(n.position, n.measured?.width ?? CARD_W, n.measured?.height ?? 60, 250);
      }),
    );
  }, [focus?.n]);

  // Nothing moves because you selected (canvas F2): the inspector opens over the canvas. Only a
  // selection it hides completely is brought out, by the least pan, and put back on close (unless
  // you moved the view meanwhile).
  const beforePan = useRef<Viewport | null>(null);
  useEffect(() => {
    if (!selection) {
      if (beforePan.current) void rf.setViewport(beforePan.current, { duration: 200 });
      beforePan.current = null;
      return;
    }
    const run = () => {
      const c = clearArea();
      const box = boxOf(selection);
      if (!c || !box) return;
      const a = rf.flowToScreenPosition(box.p);
      if (a.x < c.right) return; // some of it shows: leave the view alone
      const was = reveal(box.p, box.w, box.h);
      if (was) beforePan.current ??= was;
    };
    requestAnimationFrame(() => requestAnimationFrame(run));
  }, [selection]);

  /** A selection's box in flow px: a block, or the middle of a wire. */
  const boxOf = (sel: NonNullable<typeof selection>) => {
    if (sel.kind === 'step') {
      const n = rf.getNode(sel.id);
      return n ? { p: n.position, w: n.measured?.width ?? CARD_W, h: n.measured?.height ?? 60 } : undefined;
    }
    const e = rf.getEdge(sel.id);
    const [a, b] = e ? [rf.getNode(e.source), rf.getNode(e.target)] : [];
    if (!a || !b) return undefined;
    return { p: { x: (a.position.x + (a.measured?.width ?? CARD_W) + b.position.x) / 2 - 20, y: (a.position.y + b.position.y) / 2 }, w: 40, h: 40 };
  };

  return { clearArea, reveal, fit, beforePan };
}
