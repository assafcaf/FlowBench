/**
 * What an ended run left uncommitted, and the person's own commit of it (ADR-0048 item 6): the
 * engine never commits for the workflow. The card names the files the engine last read in the
 * run's checkout and commits them on the run's branch, with a message prefilled from the last
 * step that worked; the engine stages only the run's files (the harness is never one of them)
 * and shows the branch in the person's repository as it does after every git move.
 */
import { useState } from 'react';
import { DRESS_LIMITS } from '@flowbench/contracts';
import { Button } from '../ui';
import { Icon } from '../ui/Icon';
import { useServerAction } from '../server/useServerAction';
import { commitRunWork, type RunView } from './api';

const plural = (n: number, w: string) => `${String(n)} ${w}${n === 1 ? '' : 's'}`;

/** Files shown before "and n more". */
const SHOWN_FILES = 8;

/** The message the field starts with: the last step that worked, said once. */
export const commitMessageOf = (u: NonNullable<RunView['uncommitted']>): string => (u.step ? `${u.step}: work the run left uncommitted` : 'Work the run left uncommitted');

/** One line, within the engine's limit: what the command takes, or why not. */
export function messageProblem(text: string): string | undefined {
  const t = text.trim();
  if (!t) return 'Say what the commit holds.';
  if (/[\r\n]/.test(t)) return 'Keep the message to one line.';
  if (t.length > DRESS_LIMITS.messageChars) return `Keep the message under ${String(DRESS_LIMITS.messageChars)} characters.`;
  return undefined;
}

export function CommitWork({ run }: { run: Pick<RunView, 'rid' | 'branch' | 'uncommitted'> }) {
  const u = run.uncommitted;
  const [message, setMessage] = useState(() => (u ? commitMessageOf(u) : ''));
  const { busy, err, setErr, run: act } = useServerAction();
  if (!u) return null;
  const shown = u.files.slice(0, SHOWN_FILES);
  const more = u.n - shown.length;
  const working = busy || u.committing === true;
  const commit = async () => {
    const why = messageProblem(message);
    if (why) return setErr(why);
    setErr(undefined);
    await act(() => commitRunWork(run.rid, message.trim()), 'Could not commit the work.');
  };
  return (
    <section className="fb-commit" aria-label="Uncommitted work">
      <p className="x-head">
        <Icon name="warn" size={14} /> <strong>Done · {plural(u.n, 'file')} not committed</strong>
        <span className="x-quiet"> The run left {u.n === 1 ? 'it' : 'them'} in its checkout. Nothing is committed for you.</span>
      </p>
      {shown.length ? (
        <ul className="x-files">
          {shown.map((f) => (
            <li key={f}>
              <code>{f}</code>
            </li>
          ))}
          {more > 0 ? <li className="x-quiet">and {plural(more, 'more file')}</li> : null}
        </ul>
      ) : null}
      <div className="x-row">
        <label className="x-msg">
          <span className="x-quiet">Commit message</span>
          <input className="fb-input" type="text" value={message} maxLength={DRESS_LIMITS.messageChars} disabled={working} onChange={(e) => setMessage(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void commit()} />
        </label>
        <Button kind="primary" disabled={working} onClick={() => void commit()} title={run.branch ? `Commits these files on ${run.branch}, and shows the branch in your repository` : 'Commits these files on the run\'s branch'}>
          <Icon name="branch" size={14} /> {working ? 'Committing…' : "Commit to the run's branch"}
        </Button>
      </div>
      {err ? (
        <p className="x-err" role="alert">
          {err}
        </p>
      ) : null}
    </section>
  );
}
