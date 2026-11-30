/**
 * The lock (round 4: one edit model). Every editable page is view only until Edit. A write button
 * pressed while locked is an explicit intent: it opens the draft, says so, then does the action.
 * Typing, pasting or changing a field while locked never opens a draft: the change is refused and
 * the toast offers Edit (pages render fields read-only while locked, so this is the safety net).
 */
import { editor, LOCKED } from '../store/editor';

/** Events that are typing into a field, not pressing a button. */
const TYPING = new Set(['input', 'change', 'beforeinput', 'keydown', 'keypress', 'keyup', 'paste', 'cut', 'drop', 'compositionend']);

const typing = (): boolean => {
  const e = typeof window !== 'undefined' ? (window.event as Event | undefined) : undefined;
  return !!e && TYPING.has(e.type);
};

export function editThen(action?: () => void): void {
  const st = editor().getState();
  if (!st.draft) {
    if (typing()) return st.toast(LOCKED, { label: 'Edit', run: () => editor().getState().startDraft() });
    st.startDraft();
    st.toast('Editing a draft. Discard draft drops it.');
  }
  action?.();
}
