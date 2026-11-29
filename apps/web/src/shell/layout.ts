/**
 * Which side panels of the workflow screen are shown: the Blocks palette (left) and the
 * Inspector (right). Hiding both leaves the canvas, with the Claude panel beside it if open.
 * Remembered in localStorage.
 */
import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';

export interface LayoutState {
  palette: boolean;
  inspector: boolean;
  toggle: (panel: 'palette' | 'inspector') => void;
}

const KEY = 'flowbench.layout';

function read(): Pick<LayoutState, 'palette' | 'inspector'> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<LayoutState>;
    return { palette: v.palette !== false, inspector: v.inspector !== false };
  } catch {
    return { palette: true, inspector: true };
  }
}

export const layoutStore = createStore<LayoutState>()((set, get) => ({
  ...read(),
  toggle: (panel) => {
    set({ [panel]: !get()[panel] } as Pick<LayoutState, typeof panel>);
    try {
      localStorage.setItem(KEY, JSON.stringify({ palette: get().palette, inspector: get().inspector }));
    } catch {
      /* a preference */
    }
  },
}));

export const useLayout = <T,>(selector: (s: LayoutState) => T): T => useStore(layoutStore, selector);
