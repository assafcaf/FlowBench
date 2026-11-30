/**
 * The workflow screen's floating panels (round 2, canvas-first editor). The canvas always owns
 * the screen; panels float over it and never reflow it:
 * - `left`: the floating panel opened from the left rail (Add blocks, Outline), or none;
 * - `details`: the workflow's own details shown in the inspector panel while nothing is selected
 *   (a block or a wire selected always shows the inspector);
 * - `minimap`: the minimap toggle.
 * `palette` / `inspector` / `toggle` keep the older two-toggle API working (header buttons).
 * Remembered in localStorage (the minimap only: panels open on demand).
 */
import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';

export type LeftPanel = 'blocks' | 'outline';

export interface LayoutState {
  left: LeftPanel | null;
  details: boolean;
  minimap: boolean;
  /** Older API: the left panel is open. */
  palette: boolean;
  /** Older API: the workflow details panel is open. */
  inspector: boolean;
  openLeft: (p: LeftPanel | null) => void;
  setDetails: (v: boolean) => void;
  setMinimap: (v: boolean) => void;
  toggle: (panel: 'palette' | 'inspector') => void;
}

const KEY = 'flowbench.layout';

function readMinimap(): boolean {
  try {
    return (JSON.parse(localStorage.getItem(KEY) ?? '{}') as { minimap?: boolean }).minimap === true;
  } catch {
    return false;
  }
}

export const layoutStore = createStore<LayoutState>()((set, get) => ({
  left: null,
  details: false,
  minimap: readMinimap(),
  palette: false,
  inspector: false,
  openLeft: (left) => set({ left, palette: left !== null }),
  setDetails: (details) => set({ details, inspector: details }),
  setMinimap: (minimap) => {
    set({ minimap });
    try {
      localStorage.setItem(KEY, JSON.stringify({ minimap }));
    } catch {
      /* a preference */
    }
  },
  toggle: (panel) => {
    if (panel === 'palette') get().openLeft(get().left ? null : 'blocks');
    else get().setDetails(!get().details);
  },
}));

export const useLayout = <T,>(selector: (s: LayoutState) => T): T => useStore(layoutStore, selector);
