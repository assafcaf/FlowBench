/**
 * Install harness (part 2b): a saved version's harness for Claude Code used directly (its tool
 * servers in .mcp.json), put on its own branch of a repository as one commit of the person's,
 * `flowbench/install-<project>-<workflow>-v<n>`. The engine makes the commit in its own clone and
 * shows the branch in the repository; the folder's files, its checked-out branch and every other
 * branch stay as they are. The person merges the branch when they want the harness.
 */
import type { InstallAnswer } from '@flowbench/contracts';
import { useEffect, useState } from 'react';
import { installHarness, listFolders, type RunFolder } from '../runs/api';
import { authorProblem, savedAuthor, type Author } from '../runs/author';
import { KEYS, writeText } from '../storage';
import { useProjects } from '../store/projects';
import { useServerAction } from '../server/useServerAction';
import { Button } from '../ui/controls';
import { Icon } from '../ui/Icon';

const NO_AUTHOR = /name no author/;

export function InstallHarness({ n, onClose }: { n: number; onClose: () => void }) {
  const project = useProjects((r) => r.current);
  const [folders, setFolders] = useState<RunFolder[] | undefined>();
  const [folder, setFolder] = useState('');
  const [author, setAuthor] = useState<Author>(savedAuthor);
  const [ask, setAsk] = useState(false);
  // ADR-0068: off by default; an install-time choice that never changes the version
  const [way, setWay] = useState(false);
  const [done, setDone] = useState<InstallAnswer | undefined>();
  const { busy, err, setErr, run } = useServerAction();

  useEffect(() => {
    let live = true;
    listFolders(project)
      .then((list) => {
        if (!live) return;
        const repos = list.filter((f) => f.git.repo);
        setFolders(repos);
        setFolder((was) => was || repos[0]?.path || '');
      })
      .catch((e: unknown) => live && setErr(e instanceof Error ? e.message : 'Could not list the repositories.'));
    return () => {
      live = false;
    };
  }, [project, setErr]);

  const install = async () => {
    const why = ask ? authorProblem(author) : undefined;
    if (why) return setErr(why);
    setErr(undefined);
    setDone(undefined);
    const given = ask ? { name: author.name.trim(), email: author.email.trim() } : undefined;
    const ok = await run(
      async () => setDone(await installHarness({ project, version: n, folder, ...(given ? { author: given } : {}), ...(way ? { wayOfWorking: 'skill' as const } : {}) })),
      'Could not install the harness.',
      (e) => e instanceof Error && NO_AUTHOR.test(e.message) && setAsk(true),
    );
    if (ok && given) writeText(KEYS.commitAuthor, JSON.stringify(given));
  };

  return (
    <section className="fb-install" aria-label="Install harness">
      <p className="x-head">
        <Icon name="branch" size={14} /> <strong>Install v{n}’s harness in a repository</strong>
        <span className="x-quiet"> One commit on its own branch, for Claude Code used directly. Your files and branches stay as they are; merge the branch when you want it.</span>
      </p>
      {folders === undefined && !err ? <p className="x-quiet">Looking for repositories…</p> : null}
      {folders !== undefined && folders.length === 0 ? <p className="x-quiet">No repository is open to FlowBench yet. Add one from the Run dialog.</p> : null}
      {folders !== undefined && folders.length > 0 ? (
        <div className="x-row">
          <label className="x-msg">
            <span className="x-quiet">Repository</span>
            <select className="fb-input" value={folder} disabled={busy} onChange={(e) => (setFolder(e.target.value), setDone(undefined))}>
              {folders.map((f) => (
                <option key={f.path} value={f.path}>
                  {f.name}
                </option>
              ))}
            </select>
          </label>
          <Button kind="primary" disabled={busy || !folder} onClick={() => void install()}>
            <Icon name="branch" size={14} /> {busy ? 'Installing…' : 'Install'}
          </Button>
          <Button kind="quiet" disabled={busy} onClick={onClose}>
            Close
          </Button>
        </div>
      ) : null}
      {folders !== undefined && folders.length > 0 ? <WayOfWorking on={way} disabled={busy} onChange={(v) => (setWay(v), setDone(undefined))} /> : null}
      {ask ? (
        <div className="x-row" data-author="ask">
          <span className="x-quiet x-why">The repository's git settings name no author. Who is it?</span>
          <label className="x-msg">
            <span className="x-quiet">Name</span>
            <input className="fb-input" type="text" autoComplete="name" value={author.name} disabled={busy} onChange={(e) => setAuthor({ ...author, name: e.target.value })} />
          </label>
          <label className="x-msg">
            <span className="x-quiet">Email</span>
            <input className="fb-input" type="email" autoComplete="email" value={author.email} disabled={busy} onChange={(e) => setAuthor({ ...author, email: e.target.value })} />
          </label>
        </div>
      ) : null}
      {done ? <Outcome a={done} /> : null}
      {err ? (
        <p className="fb-err" role="alert">
          {err}
        </p>
      ) : null}
    </section>
  );
}

/** ADR-0068: the suggested way of working, a skill written from the workflow, installed only when asked for. */
export function WayOfWorking({ on, disabled, onChange }: { on: boolean; disabled: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="x-row x-check" data-way-of-working>
      <input type="checkbox" checked={on} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>
        Add a suggested way of working
        <span className="x-quiet"> A skill that walks a person or an agent through the workflow step by step. It changes nothing in the version.</span>
      </span>
    </label>
  );
}

export function Outcome({ a }: { a: InstallAnswer }) {
  if (a.ok)
    return (
      <p className="x-ok" role="status">
        <Icon name="check" size={14} /> {a.made ? 'Installed on' : 'Already installed on'} <code>{a.branch}</code>
        {a.commit ? (
          <>
            {' '}
            at <code>{a.commit.slice(0, 7)}</code>
          </>
        ) : null}
        {a.made ? '. Merge it when you want the harness.' : ': nothing new to commit.'}
      </p>
    );
  return (
    <div className="fb-err" role="alert">
      <p>Nothing was installed.</p>
      <ul>
        {a.blockers.map((b) => (
          <li key={b}>{b}</li>
        ))}
        {a.conflicts.map((c) => (
          <li key={c.path}>
            <code>{c.path}</code> is a file of yours where the harness puts its own: {c.reason}
          </li>
        ))}
      </ul>
    </div>
  );
}
