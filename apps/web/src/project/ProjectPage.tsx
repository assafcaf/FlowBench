/**
 * Projects. A project is one workflow file: its Library and all its workflows (it compiles to
 * one harness). `…/settings` holds the open project's settings (HarnessBlock). #/projects lists
 * every project.
 */
import { useState } from 'react';
import { useEditor } from '../store/editor';
import { createProject, deleteProject, openProject, projectDoc, projectStats, useProjects } from '../store/projects';
import { href } from '../store/route';
import { Button } from '../ui/controls';
import { Icon } from '../ui/Icon';
import { HarnessIdentityBlock } from './HarnessBlock';
import './project.css';

const when = (t: number) => new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** The open project's settings (`…/settings`): the harness it compiles to, its targets with the
 *  model map, its params. The project's workflows, Library and versions live on its home. */
export function ProjectPage() {
  const doc = useEditor((s) => s.doc);
  return (
    <div className="fb-page fb-proj">
      <HarnessIdentityBlock doc={doc} />
    </div>
  );
}

/** Every project. `create`: arrived from New project, so the name field has the focus. */
export function ProjectsPage({ create }: { create?: boolean } = {}) {
  const items = useProjects((r) => r.items);
  const current = useProjects((r) => r.current);
  useEditor((s) => s.doc); // the open project's card follows edits
  const [name, setName] = useState('');
  const [confirm, setConfirm] = useState<string | null>(null);
  return (
    <div className="fb-page fb-projects">
      <form
        className="fb-addrow"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) void createProject(name.trim());
          setName('');
        }}
      >
        <input className="fb-input" autoFocus={create} value={name} placeholder="New project name" aria-label="New project name" onChange={(e) => setName(e.target.value)} />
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
                  <Icon name="project" size={16} />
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
                  <a className="fb-btn is-small" href={href({ screen: 'home' })}>
                    View
                  </a>
                ) : (
                  <Button small onClick={() => void openProject(p.id)}>
                    Open
                  </Button>
                )}
                {open ? null : confirm === p.id ? (
                  <>
                    <Button small kind="danger" onClick={() => (void deleteProject(p.id), setConfirm(null))}>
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
