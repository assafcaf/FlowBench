/** Canvas-local UI state: the quick-add popover, the context menu, the clipboard and what the
 *  canvas currently shows (so actions place new blocks among the blocks you see). */
import type { Slug } from '@flowbench/schema';
import { create } from 'zustand';
import type { Clip, WireEnd } from '../store/ops';
import type { Frame } from './layout';

/** What the quick-add popover is for. */
export interface QuickReq {
  /** Where the popover opens (client px). */
  screen: { x: number; y: number };
  /** Where the new block goes (flow px, its top-left). */
  at: { x: number; y: number };
  /** The new block takes what this output gives. */
  from?: WireEnd;
  /** The new block feeds this input. */
  to?: WireEnd;
  /** The new block goes on this connection. */
  splice?: Slug;
}

export type MenuTarget = { kind: 'step'; id: Slug } | { kind: 'connection'; id: Slug } | { kind: 'pane'; at: { x: number; y: number } };

export interface CanvasUi {
  quick: QuickReq | null;
  menu: { x: number; y: number; target: MenuTarget } | null;
  /** The sub-workflow block whose inside is peeked at, in place. */
  peek: Slug | null;
  /** The wire under the pointer: it shows its type and a "+". */
  hover: Slug | null;
  setPeek: (id: Slug | null) => void;
  openQuick: (q: QuickReq | null) => void;
  openMenu: (m: CanvasUi['menu']) => void;
}

export const useCanvasUi = create<CanvasUi>()((set) => ({
  quick: null,
  menu: null,
  peek: null,
  hover: null,
  setPeek: (peek) => set({ peek }),
  openQuick: (quick) => set({ quick, menu: null }),
  openMenu: (menu) => set({ menu, quick: null }),
}));

/** What the canvas shows right now; set by the canvas on every render. */
export const view: {
  wf?: Slug;
  positions: Record<Slug, { x: number; y: number }>;
  sizes: Map<Slug, { width: number; height: number }>;
  frame?: Frame;
  /** The flow point at the centre of the visible canvas. */
  centre: () => { x: number; y: number };
  /** Flow point → client px. */
  toScreen: (p: { x: number; y: number }) => { x: number; y: number };
  /** Last pointer position over the canvas (flow px). */
  pointer?: { x: number; y: number };
  /** True when the flow box is fully visible. */
  inView: (p: { x: number; y: number }, w: number, h: number) => boolean;
} = {
  positions: {},
  sizes: new Map(),
  centre: () => ({ x: 0, y: 0 }),
  toScreen: (p) => p,
  inView: () => true,
};

/** The canvas clipboard (Copy, Paste, Duplicate); kept for the session. */
export const clipboard: { clip: Clip | null; from?: Slug; pastes: number } = { clip: null, pastes: 0 };

/** Hover on a wire: it lights after a short rest (so a click that selects a wire never lands on a
 *  "+" that just appeared under the pointer), and stays a moment on leave so the pointer can reach
 *  its "+". `now` keeps it lit at once (the pointer is on the "+"). */
let hoverTimer: ReturnType<typeof setTimeout> | undefined;
export function hoverWire(id: Slug | null, now = false): void {
  clearTimeout(hoverTimer);
  if (id && (now || useCanvasUi.getState().hover === id)) {
    if (useCanvasUi.getState().hover !== id) useCanvasUi.setState({ hover: id });
    return;
  }
  hoverTimer = setTimeout(() => useCanvasUi.setState({ hover: id }), id ? 250 : 180);
}
