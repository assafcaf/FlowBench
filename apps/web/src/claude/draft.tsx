/**
 * One Edit for the whole project (header): until it is pressed, everything is locked for
 * everyone (canvas, inspector, Library, the agent). Edit opens a draft on top of the latest
 * version vN; every change until Update lands in that one draft, and Update saves it as v(N+1).
 * Discard goes back to vN and saves nothing. An earlier version opens as a draft too.
 */
import { useState } from 'react';
import { editor, useEditor } from '../store/editor';
import { useVersions, versions } from '../store/versions';
import { useChat } from './chat';

const when = (t: number) => new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export function startEdit(): void {
  editor().getState().startDraft();
}

/** Header: ✎ Edit (and Versions) when locked; Undo, Redo, Discard and Update while editing. */
export function EditControls() {
  const draft = useEditor((s) => !!s.draft);
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  if (!draft)
    return (
      <>
        <VersionsMenu />
        <button type="button" className="fb-btn is-small fb-editbtn" onClick={startEdit} title="Unlock the whole workflow (blocks, connections, Library, the agent) as a draft; nothing is saved until Update">
          ✎ Edit
        </button>
      </>
    );
  return (
    <>
      <div className="fb-undo">
        <button type="button" className="fb-btn is-quiet is-small" disabled={!canUndo} onClick={() => editor().getState().undo()} title="Undo (Ctrl+Z)" aria-label="Undo">
          ↶
        </button>
        <button type="button" className="fb-btn is-quiet is-small" disabled={!canRedo} onClick={() => editor().getState().redo()} title="Redo (Ctrl+Shift+Z)" aria-label="Redo">
          ↷
        </button>
      </div>
      <DraftActions />
    </>
  );
}

export function update(): void {
  const st = editor().getState();
  if (!st.draft) return;
  const changed = st.doc !== st.draft.base;
  st.commitDraft();
  const top = versions.getState().list[0];
  st.toast(changed && top ? `Saved as v${top.n}.` : 'No changes: still the same version.');
}

export function discard(): void {
  const st = editor().getState();
  if (!st.draft) return;
  st.discardDraft();
  const top = versions.getState().list[0];
  st.toast(`Discarded the draft: back to ${top ? `v${top.n}` : 'the saved version'}.`);
}

/** The two buttons that end a draft. Off while the agent is still working on it. */
export function DraftActions({ small = true }: { small?: boolean }) {
  const running = useChat((s) => s.running);
  const cls = `fb-btn${small ? ' is-small' : ''}`;
  const why = running ? 'Wait for the agent to finish, or Stop it' : undefined;
  return (
    <>
      <button type="button" className={cls} disabled={running} title={why ?? 'Throw the draft away and go back to your saved workflow'} onClick={discard}>
        Discard
      </button>
      <button type="button" className={`${cls} is-primary`} disabled={running} title={why ?? 'Make the draft your saved workflow (the old one is kept)'} onClick={update}>
        Update workflow
      </button>
    </>
  );
}

/** The strip under the header while a draft is open: what is on screen is not saved yet. */
export function DraftBar() {
  const draft = useEditor((s) => s.draft);
  const changed = useEditor((s) => (s.draft ? s.doc !== s.draft.base : false));
  const top = useVersions()[0];
  if (!draft) return null;
  const v = top ? `v${top.n}` : 'the saved version';
  return (
    <div className="fb-draftbar" role="status">
      <span className="x-pill">✎ Editing</span>
      <span className="x-t">
        Draft on top of {v}. {changed ? 'Everything you and the agent change' : 'Everything you and the agent change from now'} lands in this one draft; Update saves it as {top ? `v${top.n + 1}` : 'the next version'}, Discard goes back to {v}.
      </span>
    </div>
  );
}

/** The project's versions, newest first: one per Update. The latest is the saved workflow; an
 *  earlier one opens as a draft (Update saves it as the next version). */
export function VersionsMenu() {
  const list = useVersions();
  const draft = useEditor((s) => !!s.draft);
  const [open, setOpen] = useState(false);
  const top = list[0];
  return (
    <div className="x-hist fb-versions">
      <button type="button" className="fb-btn is-quiet is-small" aria-expanded={open} disabled={!list.length} onClick={() => setOpen(!open)} title="Every Update saves the next version">
        {top ? `v${top.n}` : 'Versions'} ▾
      </button>
      {open ? (
        <ul className="x-menu" role="menu">
          {list.map((v, i) => (
            <li key={v.id}>
              <button
                type="button"
                role="menuitem"
                className={i === 0 ? 'is-latest' : undefined}
                aria-current={i === 0 || undefined}
                disabled={draft || i === 0}
                title={i === 0 ? 'The latest version: what is saved now' : draft ? 'Update or Discard the draft first' : `Open v${v.n} as a draft; Update saves it as v${(top?.n ?? 0) + 1}`}
                onClick={() => {
                  setOpen(false);
                  const st = editor().getState();
                  if (st.draft || i === 0) return;
                  st.startDraft();
                  st.applyAgent(structuredClone(v.doc), `restore-v${v.n}`);
                  st.toast(`v${v.n} is open as a draft. Update saves it as v${(top?.n ?? 0) + 1}; Discard goes back to v${top?.n}.`);
                }}
              >
                <span className="x-t">
                  <strong>v{v.n}</strong>
                  {i === 0 ? ' · latest' : ''} · {v.note}
                </span>
                <span className="x-when">{when(v.at)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** Above the message box: read-only (with Edit) or editing a draft (with Discard / Update). */
export function ModeRow() {
  const draft = useEditor((s) => !!s.draft);
  const available = useChat((s) => s.available);
  if (available === false) return null;
  return draft ? (
    <div className="x-mode is-edit" role="status">
      <span>
        <strong>Editing.</strong> The agent's changes go to the draft; Update workflow at the top saves them.
      </span>
    </div>
  ) : (
    <div className="x-mode" role="status">
      <span>
        <strong>Locked.</strong> The agent can look and answer. When a change is needed it asks you to open edit mode (or press ✎ Edit at the top).
      </span>
    </div>
  );
}
