/**
 * What an ended run left uncommitted, and the person's own commit of it (ADR-0048 item 6): the
 * engine never commits for the workflow. The card names the files the engine last read in the
 * run's checkout and commits them on the run's branch, with a message prefilled from the run's
 * title. As GitHub commits from its web page, the author is the person and the committer is
 * FlowBench: the author is the one the repository's own git settings name, else the person is
 * asked once for a name and an address (this browser offers them again next time). The commit is
 * one fact in the run's log, drawn when it comes over the run's stream.
 */
import { useState } from 'react';
import { DRESS_LIMITS } from '@flowbench/contracts';
import { Button } from '../ui';
import { Icon } from '../ui/Icon';
import { useServerAction } from '../server/useServerAction';
import { KEYS, readText, writeText } from '../storage';
import type { RunView } from './api';
import { commitRunWork } from './store';

const plural = (n: number, w: string) => `${String(n)} ${w}${n === 1 ? '' : 's'}`;

/** Files shown before "and n more". */
const SHOWN_FILES = 8;

type Author = { name: string; email: string };

/** The message the field starts with: the run's own title (what the person asked, or the ticket). */
export const commitMessageOf = (run: Pick<RunView, 'title' | 'workflow'>): string => {
  const t = run.title?.trim();
  return t ? t.slice(0, DRESS_LIMITS.messageChars) : `${run.workflow}: the run's work`;
};

/** One line, within the engine's limit: what the command takes, or why not. */
export function messageProblem(text: string): string | undefined {
  const t = text.trim();
  if (!t) return 'Say what the commit holds.';
  if (/[\r\n]/.test(t)) return 'Keep the message to one line.';
  if (t.length > DRESS_LIMITS.messageChars) return `Keep the message under ${String(DRESS_LIMITS.messageChars)} characters.`;
  return undefined;
}

/** A name and an address as git takes them (the engine proves them again): why not, or nothing. */
export function authorProblem(a: Author): string | undefined {
  if (!a.name.trim() || /[\r\n<>]/.test(a.name)) return 'Give your name for the commit.';
  if (!/^[^\s<>@]+@[^\s<>@]+$/.test(a.email.trim())) return 'Give the email address your commits use.';
  return undefined;
}

/** What this browser was given last time, if anything. */
function savedAuthor(): Author {
  try {
    const v = JSON.parse(readText(KEYS.commitAuthor) ?? '{}') as Partial<Author>;
    return { name: typeof v.name === 'string' ? v.name : '', email: typeof v.email === 'string' ? v.email : '' };
  } catch {
    return { name: '', email: '' };
  }
}

export function CommitWork({ run }: { run: Pick<RunView, 'rid' | 'branch' | 'title' | 'workflow' | 'uncommitted' | 'committed'> }) {
  const u = run.uncommitted;
  const [message, setMessage] = useState(() => commitMessageOf(run));
  const [author, setAuthor] = useState<Author>(savedAuthor);
  const { busy, err, setErr, run: act } = useServerAction();
  const done = run.committed;
  if (!u) {
    return done ? (
      <p className="fb-committed">
        <Icon name="branch" size={14} /> Committed {done.commit ? <code>{done.commit.slice(0, 7)}</code> : null}
        {done.by ? ` by ${done.by}` : ''}
        {run.branch ? ` on ${run.branch}` : ''}: “{done.message}”
      </p>
    ) : null;
  }
  const shown = u.files.slice(0, SHOWN_FILES);
  const more = u.n - shown.length;
  const working = busy || u.committing === true;
  const ask = u.author === undefined;
  const commit = async () => {
    const why = messageProblem(message) ?? (ask ? authorProblem(author) : undefined);
    if (why) return setErr(why);
    setErr(undefined);
    const given = ask ? { name: author.name.trim(), email: author.email.trim() } : undefined;
    const ok = await act(() => commitRunWork(run.rid, { message: message.trim(), ...(given ? { author: given } : {}) }), 'Could not commit the work.');
    if (ok && given) writeText(KEYS.commitAuthor, JSON.stringify(given));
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
      {ask ? (
        <div className="x-row" data-author="ask">
          <span className="x-quiet x-why">Your repository's git settings name no author. Who is it?</span>
          <label className="x-msg">
            <span className="x-quiet">Name</span>
            <input className="fb-input" type="text" autoComplete="name" value={author.name} disabled={working} onChange={(e) => setAuthor({ ...author, name: e.target.value })} />
          </label>
          <label className="x-msg">
            <span className="x-quiet">Email</span>
            <input className="fb-input" type="email" autoComplete="email" value={author.email} disabled={working} onChange={(e) => setAuthor({ ...author, email: e.target.value })} />
          </label>
        </div>
      ) : null}
      <div className="x-row">
        <label className="x-msg">
          <span className="x-quiet">Commit message</span>
          <input className="fb-input" type="text" value={message} maxLength={DRESS_LIMITS.messageChars} disabled={working} onChange={(e) => setMessage(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void commit()} />
        </label>
        <Button kind="primary" disabled={working} onClick={() => void commit()} title={`${ask ? 'As the author you name' : `As ${u.author?.name ?? ''} <${u.author?.email ?? ''}>`}, committed by FlowBench${run.branch ? ` on ${run.branch}` : ''}`}>
          <Icon name="branch" size={14} /> {working ? 'Committing…' : "Commit to the run's branch"}
        </Button>
      </div>
      {!ask && u.author ? (
        <p className="x-quiet x-as">
          As {u.author.name} &lt;{u.author.email}&gt;, from your repository's git settings
        </p>
      ) : null}
      {err ? (
        <p className="x-err" role="alert">
          {err}
        </p>
      ) : null}
    </section>
  );
}
