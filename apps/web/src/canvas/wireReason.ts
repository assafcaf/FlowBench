/** Why the wire being drawn is refused (shown next to the cursor). */
import { create } from 'zustand';

export const useWireReason = create<{ reason: string | null; set: (r: string | null) => void }>()((set) => ({
  reason: null,
  set: (reason) => set((s) => (s.reason === reason ? s : { reason })),
}));
