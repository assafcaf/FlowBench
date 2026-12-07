/**
 * The run controls in force (ADR-0060): when the run's steps start, set by a person in words to
 * the run's orchestrator. The page only shows them, each with an Undo, which is a fact of its own;
 * there is no form for setting one (words are the only surface): with none in force, one quiet
 * line opens the run's talk. An Undo puts back what the
 * control replaced, and the page draws it when the fact comes over the run's stream.
 */
import { Button } from '../ui';
import { Icon } from '../ui/Icon';
import { useServerAction } from '../server/useServerAction';
import type { RunView } from './api';
import { undoRunControl } from './store';
import { clock } from './words';

/** `onTalk` opens the run's talk with its orchestrator: the one place a control is set. */
export function RunControls({ run, onTalk }: { run: Pick<RunView, 'rid' | 'controls'>; onTalk: () => void }) {
  const { busy, err, run: act } = useServerAction();
  const list = run.controls ?? [];
  if (!list.length) {
    return (
      <p className="fb-controls is-none">
        <Button kind="quiet" small title="Say it in the run's talk, for example: run two at a time" onClick={onTalk}>
          <Icon name="chats" size={14} /> Tell the orchestrator to change the pace
        </Button>
      </p>
    );
  }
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
              {c.by !== undefined ? ` · ${c.by}` : ''}
              {c.via === 'orchestrator' ? ' through the orchestrator' : ''} · {clock(c.at)}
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
