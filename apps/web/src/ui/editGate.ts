/**
 * The lock, designed instead of explained (expert review 2026-11-29: product F3, content F5).
 * A write action stays visible and enabled while the project is locked. Pressing it is an explicit
 * intent: it opens the draft (the saved version is kept; Discard draft drops it) and then does the
 * action. Canvas dragging and the Assistant stay locked until Edit, as before.
 */
import { editor } from '../store/editor';

export function editThen(action?: () => void): void {
  const st = editor().getState();
  if (!st.draft) {
    st.startDraft();
    st.toast('Editing a draft. The saved version is kept until you save; Discard draft drops it.');
  }
  action?.();
}
