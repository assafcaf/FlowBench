/** The list of kept versions for the UI (localStorage holds the truth, see persist.ts). */
import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';
import { loadVersions, type SavedVersion } from './persist';

export const versions = createStore<{ list: SavedVersion[]; set: (list: SavedVersion[]) => void }>()((set) => ({
  list: loadVersions(),
  set: (list) => set({ list }),
}));

export const useVersions = (): SavedVersion[] => useStore(versions, (s) => s.list);
