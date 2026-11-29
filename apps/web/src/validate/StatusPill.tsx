/** Header status: shown only when the project has errors or warnings (silence means fine), in the
 *  same words as the canvas status (ui/stateWords). The canvas owns status on its own route, so the
 *  header leaves it out there. Opens the Problems drawer. */
import { editor } from '../store/editor';
import { Icon } from '../ui/Icon';
import { hasProblems, statusWords } from '../ui/stateWords';
import { errorsOf, useDiagnostics, warningsOf } from './diagnostics';
import './validate.css';

export function StatusPill() {
  const diags = useDiagnostics();
  const e = errorsOf(diags).length;
  const w = warningsOf(diags).length;
  if (!hasProblems(e, w)) return null;
  const open = () => {
    const st = editor().getState();
    if (st.route.screen !== 'workflow') st.navigate({ screen: 'workflow' });
    st.setUi({ drawer: true });
  };
  return (
    <button type="button" className={`fb-pill ${e ? 'is-err' : 'is-warn'}`} onClick={open} data-status={e ? 'errors' : 'warnings'}>
      <Icon name={e ? 'error' : 'warn'} size={14} />
      {statusWords(e, w)}
    </button>
  );
}
