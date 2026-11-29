/** Header status pill: "✓ ready" / "✗ 3 errors" (+ warnings). Opens the Validate drawer. */
import { editor } from '../store/editor';
import { errorsOf, useDiagnostics, warningsOf } from './diagnostics';

export function StatusPill() {
  const diags = useDiagnostics();
  const e = errorsOf(diags).length;
  const w = warningsOf(diags).length;
  const open = () => {
    const st = editor().getState();
    if (st.route.screen !== 'workflow') st.navigate({ screen: 'workflow' });
    st.setUi({ drawer: true });
  };
  return (
    <button type="button" className={`fb-pill ${e ? 'is-err' : 'is-ok'}`} onClick={open} title="Show every problem in the file" data-status={e ? 'errors' : 'ready'}>
      {e ? `✗ ${e} error${e > 1 ? 's' : ''}` : '✓ ready'}
      {w ? <span className="x-pw">· {w} warning{w > 1 ? 's' : ''}</span> : null}
    </button>
  );
}
