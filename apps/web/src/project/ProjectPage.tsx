/**
 * Projects. A project is one workflow file: its Library and all its workflows (it compiles to
 * one harness). #/project shows the open project: its workflows people start and its
 * sub-workflows (open; while editing add, rename, reorder, switch, delete) and its Library. #/projects lists every project.
 */
import type { WorkflowFile } from '@flowbench/schema';
import { useState } from 'react';
import { editor, useEditor } from '../store/editor';
import { addWorkflow, cannotDeleteWorkflow, cannotSwitchStart, moveWorkflow, removeWorkflow, setStartable } from '../store/ops';
import { monogram, workflowLists } from '../shell/wfTree';
import { createProject, deleteProject, openProject, projectDoc, projectStats, useProjects } from '../store/projects';
import { href, workflowHref } from '../store/route';
import { TypeTile } from '../ui/Chip';
import { ProjectSettings } from '../inspector/WorkflowDetails';
import { Button, CommitInput } from '../ui/controls';
import { COLLECTION, ENTITY, type EntityKind } from '../ui/types';

const KINDS: EntityKind[] = ['agent', 'skill', 'rule', 'artifact', 'script'];
const when = (t: number) => new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

function edit(fn: (d: WorkflowFile) => void) {
  editor().getState().edit(fn);
}

/** The open project. */
export function ProjectPage() {
  const doc = useEditor((s) => s.doc);
  const editing = useEditor((s) => !!s.draft);
  return (
    <div className="fb-page fb-project">
      <header className="fb-ehead">
        <span className="fb-ptile" aria-hidden>
          ▣
        </span>
        <div className="x-t">
          <div className="x-kind">
            Project · compiles to one harness · <a href={href({ screen: 'projects' })}>All projects</a>
          </div>
          <h1>{doc.harness.name}</h1>
          {doc.harness.description ? <p>{doc.harness.description}</p> : null}
        </div>
      </header>

      <WorkflowSection started editing={editing} />
      <WorkflowSection started={false} editing={editing} />

      <section className="fb-card fb-psettings" aria-labelledby="p-settings" id="settings">
        <div className="x-cardhead">
          <h3 id="p-settings">Project settings</h3>
          <span className="fb-note">{editing ? 'The harness this project compiles to.' : 'Press ✎ Edit at the top to change them.'}</span>
        </div>
        <fieldset className="fb-lockset" disabled={!editing}>
          <ProjectSettings doc={doc} />
        </fieldset>
      </section>

      <section className="fb-card">
        <div className="x-cardhead">
          <h3>Library of this project</h3>
          <span className="fb-note">Agents, skills, rules, artifact types and scripts belong to this project; its workflows use them.</span>
        </div>
        <div className="fb-libgrid">
          {KINDS.map((k) => {
            const n = doc.library[COLLECTION[k]].length;
            return (
              <a key={k} className="x-cell" href={href({ screen: 'library', tab: k })}>
                <TypeTile kind={k} />
                <span className="x-n">{n}</span>
                <span className="x-t">{ENTITY[k].plural}</span>
              </a>
            );
          })}
        </div>
      </section>
    </div>
  );
}

const names = (xs: string[]) => (xs.length > 2 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : xs.join(' and '));

/** One of the two lists: the workflows people start (black), or the sub-workflows that only run
 *  as a block (white). Each workflow is listed once; while editing, rename, reorder, switch
 *  whether people can start it, add and delete. */
function WorkflowSection({ started, editing }: { started: boolean; editing: boolean }) {
  const doc = useEditor((s) => s.doc);
  const [newName, setNewName] = useState('');
  const lists = workflowLists(doc);
  const items = started ? lists.started : lists.subs;
  const all = doc.workflows.map((w) => w.id);
  const ns = doc.harness.namespace ?? '';
  return (
    <section className="fb-card" aria-labelledby={started ? 'wf-started' : 'wf-subs'}>
      <div className="x-cardhead">
        <h3 id={started ? 'wf-started' : 'wf-subs'}>
          <span className={`x-mono${started ? ' is-root' : ''}`} aria-hidden>
            {started ? 'W' : 'S'}
          </span>{' '}
          {started ? 'Workflows' : 'Sub-workflows'}
        </h3>
        <span className="fb-note">{started ? 'People start these, each with its own command. One can also run as a block inside another workflow.' : 'These only run as a block inside another workflow. Let people start one on its own and it moves up.'}</span>
      </div>
      {items.length ? (
        <ol className="fb-wflist">
          {items.map((n) => {
            const w = doc.workflows.find((x) => x.id === n.id)!;
            const i = all.indexOf(n.id);
            const why = cannotDeleteWorkflow(doc, n.id);
            const noSwitch = cannotSwitchStart(doc, n.id);
            return (
              <li key={n.id}>
                <span className={`x-mono${started ? ' is-root' : ''}${started && n.usedIn.length ? ' is-shared' : ''}`} aria-hidden>
                  {monogram(n.name)}
                </span>
                <span className="x-main">
                  {editing ? (
                    <CommitInput value={w.name} ariaLabel={`Name of ${w.name}`} onCommit={(v) => v.trim() && edit((d) => void (d.workflows.find((x) => x.id === w.id)!.name = v.trim()))} />
                  ) : (
                    <a className="x-name" href={workflowHref(w.id)}>
                      {w.name}
                    </a>
                  )}
                  <span className="x-sub">
                    {started ? (n.commands.length ? <code>{n.commands.map((c) => '/' + ns + c).join(' ')}</code> : 'No Trigger yet') : null}
                    {started && n.usedIn.length ? ' · ' : null}
                    {n.usedIn.length ? <>{started ? 'also a block in ' : 'A block in '}{names(n.usedIn)}</> : started ? null : <span className="x-warn">Not used by any workflow, so it never runs</span>}
                    {' · '}
                    {w.steps.length} block{w.steps.length === 1 ? '' : 's'}
                  </span>
                </span>
                <span className="x-acts">
                  <a className="fb-btn is-small" href={workflowHref(w.id)}>
                    Open
                  </a>
                  {editing ? (
                    <>
                      <button type="button" className="fb-btn is-quiet is-small" disabled={!!noSwitch} title={noSwitch ?? (started ? 'Only run it as a block: its Trigger becomes "called" and its command goes away' : 'Let people start it on its own: its Trigger becomes a slash command; where it is a block, nothing changes')} onClick={() => edit((d) => setStartable(d, n.id, !started))}>
                        {started ? 'Only as a block' : 'Let people start it'}
                      </button>
                      <button type="button" className="fb-btn is-quiet is-small" aria-label={`Move ${w.name} up`} disabled={i === 0} onClick={() => edit((d) => moveWorkflow(d, w.id, -1))}>
                        ↑
                      </button>
                      <button type="button" className="fb-btn is-quiet is-small" aria-label={`Move ${w.name} down`} disabled={i === all.length - 1} onClick={() => edit((d) => moveWorkflow(d, w.id, 1))}>
                        ↓
                      </button>
                      <button
                        type="button"
                        className="fb-btn is-small is-danger"
                        disabled={!!why}
                        title={why ?? `Delete ${w.name}`}
                        onClick={() => {
                          edit((d) => removeWorkflow(d, w.id));
                          editor().getState().toast(`Deleted ${w.name}`, true);
                        }}
                      >
                        Delete
                      </button>
                    </>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="fb-note">{started ? 'None yet: a project needs at least one workflow people can start.' : 'None yet. A sub-workflow is a part several workflows share.'}</p>
      )}
      {editing ? (
        <form
          className="fb-addrow"
          onSubmit={(e) => {
            e.preventDefault();
            const name = newName.trim();
            if (!name) return;
            edit((d) => void addWorkflow(d, name, started));
            setNewName('');
            editor().getState().toast(started ? `Added ${name}, with its own command.` : `Added ${name}. Use it as a block in a workflow.`);
          }}
        >
          <input className="fb-input" value={newName} placeholder={started ? 'New workflow name' : 'New sub-workflow name'} aria-label={started ? 'New workflow name' : 'New sub-workflow name'} onChange={(e) => setNewName(e.target.value)} />
          <Button small type="submit" disabled={!newName.trim()}>
            {started ? '+ Add workflow' : '+ Add sub-workflow'}
          </Button>
        </form>
      ) : null}
    </section>
  );
}

/** Every project. */
export function ProjectsPage() {
  const items = useProjects((r) => r.items);
  const current = useProjects((r) => r.current);
  useEditor((s) => s.doc); // the open project's card follows edits
  const [name, setName] = useState('');
  const [confirm, setConfirm] = useState<string | null>(null);
  return (
    <div className="fb-page fb-projects">
      <header className="fb-pagehead">
        <h2>Projects</h2>
        <p className="fb-note">Each project has its own Library and workflows, and compiles to its own harness.</p>
      </header>
      <form
        className="fb-addrow"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) createProject(name.trim());
          setName('');
        }}
      >
        <input className="fb-input" value={name} placeholder="New project name" aria-label="New project name" onChange={(e) => setName(e.target.value)} />
        <Button kind="primary" small type="submit" disabled={!name.trim()}>
          + New project
        </Button>
      </form>
      <ul className="fb-pgrid">
        {items.map((p) => {
          const doc = projectDoc(p.id);
          const st = projectStats(doc);
          const open = p.id === current;
          return (
            <li key={p.id} className={`x-card${open ? ' is-open' : ''}`}>
              <div className="x-top">
                <span className="fb-ptile" aria-hidden>
                  ▣
                </span>
                <span className="x-name">{doc?.harness.name ?? p.name}</span>
                {open ? <span className="x-open">Open</span> : null}
              </div>
              <p className="x-desc">{st.description || <span className="x-none">No description</span>}</p>
              <p className="x-meta">
                {st.workflows} workflow{st.workflows === 1 ? '' : 's'} · {st.library} Library item{st.library === 1 ? '' : 's'} · {when(p.updatedAt)}
              </p>
              <div className="x-acts">
                {open ? (
                  <a className="fb-btn is-small" href={href({ screen: 'project' })}>
                    View
                  </a>
                ) : (
                  <Button small onClick={() => openProject(p.id)}>
                    Open
                  </Button>
                )}
                {open ? null : confirm === p.id ? (
                  <>
                    <Button small kind="danger" onClick={() => (deleteProject(p.id), setConfirm(null))}>
                      Delete for good
                    </Button>
                    <Button small kind="quiet" onClick={() => setConfirm(null)}>
                      Keep
                    </Button>
                  </>
                ) : (
                  <Button small kind="quiet" onClick={() => setConfirm(p.id)}>
                    Delete
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
