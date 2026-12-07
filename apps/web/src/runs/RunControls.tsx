/**
 * The run controls in force (ADR-0060): when the run's steps start, set by a person in words to
 * the run's orchestrator. The page only shows them, each with an Undo, which is a fact of its own;
 * there is no form for setting one (words are the only surface). An Undo puts back what the
 * control replaced, and the page draws it when the fact comes over the run's stream.
 */
import { Button } from '../ui';
import { Icon } from '../ui/Icon';
import { useServerAction } from '../server/useServerAction';
import type { RunView } from './api';
import { undoRunControl } from './store';
import { clock } from './words';

export function RunControls({ run }: { run: Pick<RunView, 'rid' | 'controls'> }) {
  const { busy, err, run: act } = useServerAction();
  const list = run.controls ?? [];
  if (!list.length) return null;
  return (
    <section className="fb-controls" aria-label="Run controls in force">
      <span className="x-head">
        <Icon name="running" size={14} /> Pace
      </span>
      <ul>
        {list.map((c) => (
          <li key={c.setting}>
            <strong>{c.text}</strong>
            <span className="x-quiet" title={c.at}>
              {c.by !== undefined ? ` · ${c.by}` : ''} · {clock(c.at)}
            </span>
            {c.undo !== undefined ? (
              <Button
                kind="quiet"
                small
                disabled={busy}
                title="Put back what this control replaced"
                onClick={() => {
                  const seq = c.undo;
                  if (seq !== undefined) void act(() => undoRunControl(run.rid, seq), 'The control was not undone.');
                }}
              >
                Undo
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {err ? (
        <p className="x-err" role="alert">
          {err}
        </p>
      ) : null}
    </section>
  );
}
