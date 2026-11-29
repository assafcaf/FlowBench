/** Header status pill: "✗ 3 errors", "◌ 2 to do" (a project that does nothing yet is not ready)
 *  or "✓ ready", plus warnings. Its tooltip says what was checked. Opens the Problems drawer. */
import { editor, useEditor } from '../store/editor';
import { ICON } from '../ui/icons';
import { checkedLine, errorsOf, todosOf, useDiagnostics, warningsOf } from './diagnostics';
import './validate.css';

export function StatusPill() {
  const diags = useDiagnostics();
  const doc = useEditor((s) => s.doc);
  const e = errorsOf(diags).length;
  const w = warningsOf(diags).length;
  const todo = e ? 0 : todosOf(doc).length;
  const open = () => {
    const st = editor().getState();
    if (st.route.screen !== 'workflow') st.navigate({ screen: 'workflow' });
    st.setUi({ drawer: true });
  };
  const state = e ? 'errors' : todo ? 'todo' : 'ready';
  return (
    <button type="button" className={`fb-pill ${e ? 'is-err' : todo ? 'is-todo' : 'is-ok'}`} onClick={open} title={`Checked ${checkedLine(doc)}. Show every problem.`} data-status={state}>
      {e ? `${ICON.error} ${e} error${e > 1 ? 's' : ''}` : todo ? `◌ ${todo} to do` : `${ICON.check} ready`}
      {w ? <span className="x-pw">· {w} warning{w > 1 ? 's' : ''}</span> : null}
    </button>
  );
}
