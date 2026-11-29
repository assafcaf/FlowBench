/**
 * Projects. A project is one workflow file: its Library and all its workflows (it compiles to
 * one harness). #/project shows the open project: its workflows people start and its
 * sub-workflows (add, reorder, switch, delete; each a write that opens the draft first), and its
 * Library, under the harness it compiles to (HarnessBlock). #/projects lists every project.
 */
import type { WorkflowFile } from '@flowbench/schema';
import { useState } from 'react';
import { editor, useEditor } from '../store/editor';
import { addWorkflow, cannotDeleteWorkflow, cannotSwitchStart, moveWorkflow, removeWorkflow, setStartable } from '../store/ops';
import { monogram, workflowLists } from '../shell/wfTree';
import { createProject, deleteProject, openProject, projectDoc, projectStats, useProjects } from '../store/projects';
import { href, workflowHref } from '../store/route';
import { Button, CommitInput } from '../ui/controls';
import { editThen } from '../ui/editGate';
import { ICON } from '../ui/icons';
import { COLLECTION, ENTITY, type EntityKind } from '../ui/types';
import { HarnessIdentityBlock } from './HarnessBlock';
import './project.css';

const KINDS: EntityKind[] = ['agent', 'skill', 'rule', 'artifact', 'script'];
const when = (t: number) => new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** A write from this page: opens the draft first when none is open (editThen). */
function edit(fn: (d: WorkflowFile) => void, key?: string) {
  editThen(() => editor().getState().edit(fn, key));
}

/** The open project: who it is (the harness it compiles to), its workflows, its Library. */
export function ProjectPage() {
  const doc = useEditor((s) => s.doc);
  const editing = useEditor((s) => !!s.draft);
  return (
    <div className="fb-page fb-proj">
      <header className="x-head">
        <span className="fb-ptile" aria-hidden>
          {ICON.project}
        </span>
        <div className="x-t">
          <div className="x-kind">
            Project · compiles to one harness · <a href={href({ screen: 'projects' })}>All projects</a>
          </div>
          <h1>{doc.harness.name}</h1>
          {doc.harness.description ? <p>{doc.harness.description}</p> : null}
        </div>
      </header>

      <HarnessIdentityBlock doc={doc} />

      <div className="x-cols">
        <WorkflowSection started editing={editing} />
        <WorkflowSection started={false} editing={editing} />
      </div>

      <section className="x-sec" aria-labelledby="p-lib">
        <h2 id="p-lib">Library</h2>
        <p className="x-lead">Agents, skills, rules, artifact types and scripts of this project; its workflows use them.</p>
        <div className="x-lib">
          {KINDS.map((k) => {
            const n = doc.library[COLLECTION[k]].length;
            return (
              <a key={k} className="x-libc" href={href({ screen: 'library', tab: k })}>
                <span className="x-g" style={{ color: ENTITY[k].hue }} aria-hidden>
                  {ENTITY[k].glyph}
                </span>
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
 *  as a block (white). Each workflow is listed once; reorder, switch, add and delete open the
 *  draft first (editThen); rename is inline while a draft is open. */
function WorkflowSection({ started, editing }: { started: boolean; editing: boolean }) {
  const doc = useEditor((s) => s.doc);
  const [newName, setNewName] = useState('');
  const lists = workflowLists(doc);
  const items = started ? lists.started : lists.subs;
  const all = doc.workflows.map((w) => w.id);
  const ns = doc.harness.namespace ?? '';
  return (
    <section className="x-sec" aria-labelledby={started ? 'wf-started' : 'wf-subs'}>
      <h2 id={started ? 'wf-started' : 'wf-subs'}>{started ? 'Workflows' : 'Sub-workflows'}</h2>
      <p className="x-lead">{started ? 'People start these, each with its own command.' : 'These run only as a block inside another workflow.'}</p>
      {items.length ? (
        <ol className="x-wfl">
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
                  <span className="x-more">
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
                  </span>
                </span>
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="x-lead">{started ? 'None yet: a project needs at least one workflow people can start.' : 'None yet. A sub-workflow is a part several workflows share.'}</p>
      )}
      {(
        <form
          className="x-add"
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
            {started ? `${ICON.add} Add workflow` : `${ICON.add} Add sub-workflow`}
          </Button>
        </form>
      )}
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
