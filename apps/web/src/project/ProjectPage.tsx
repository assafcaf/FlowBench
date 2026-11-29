/**
 * Projects. A project is one workflow file: its Library and all its workflows (it compiles to
 * one harness). #/project shows the open project: its workflows (open, add, rename, delete,
 * reorder; while editing) and what its Library holds. #/projects lists every project.
 */
import type { WorkflowFile } from '@flowbench/schema';
import { useState } from 'react';
import { editor, useEditor } from '../store/editor';
import { addWorkflow, cannotDeleteWorkflow, moveWorkflow, removeWorkflow, workflowUsers } from '../store/ops';
import { createProject, deleteProject, openProject, projectDoc, projectStats, useProjects } from '../store/projects';
import { href, workflowHref } from '../store/route';
import { TypeTile } from '../ui/Chip';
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
  const [newName, setNewName] = useState('');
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

      <section className="fb-card">
        <div className="x-cardhead">
          <h3>Workflows</h3>
          <span className="fb-note">{editing ? 'Rename, reorder, add or delete. Update workflow at the top saves it.' : 'Press ✎ Edit at the top to add, rename, reorder or delete.'}</span>
        </div>
        <ol className="fb-wflist">
          {doc.workflows.map((w, i) => {
            const users = workflowUsers(doc, w.id);
            const why = cannotDeleteWorkflow(doc, w.id);
            return (
              <li key={w.id}>
                <span className="x-g" aria-hidden>
                  {ENTITY.workflow.glyph}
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
                    {doc.root === w.id ? <span className="x-entry">Entry · its Triggers are the slash commands</span> : users.length ? <>Used in {users.map((u) => doc.workflows.find((x) => x.id === u.workflow)?.name ?? u.workflow).join(', ')}</> : <>Not used by another workflow yet</>}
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
                      <button type="button" className="fb-btn is-quiet is-small" aria-label={`Move ${w.name} up`} disabled={i === 0} onClick={() => edit((d) => moveWorkflow(d, w.id, -1))}>
                        ↑
                      </button>
                      <button type="button" className="fb-btn is-quiet is-small" aria-label={`Move ${w.name} down`} disabled={i === doc.workflows.length - 1} onClick={() => edit((d) => moveWorkflow(d, w.id, 1))}>
                        ↓
                      </button>
                      {doc.root === w.id ? null : (
                        <button type="button" className="fb-btn is-quiet is-small" title={`Make ${w.name} the entry workflow: its Triggers become the slash commands`} onClick={() => edit((d) => void (d.root = w.id))}>
                          Make entry
                        </button>
                      )}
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
        {editing ? (
          <form
            className="fb-addrow"
            onSubmit={(e) => {
              e.preventDefault();
              const name = newName.trim();
              if (!name) return;
              let id = '';
              edit((d) => {
                id = addWorkflow(d, name);
              });
              setNewName('');
              editor().getState().toast(`Added ${name}. Open it to add blocks; use it as a block in another workflow.`);
              void id;
            }}
          >
            <input className="fb-input" value={newName} placeholder="New workflow name" aria-label="New workflow name" onChange={(e) => setNewName(e.target.value)} />
            <Button small type="submit" disabled={!newName.trim()}>
              + Add workflow
            </Button>
          </form>
        ) : null}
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
