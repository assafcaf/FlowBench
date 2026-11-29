/**
 * One Edit for the whole workflow (header): until it is pressed, the workflow is locked for
 * everyone (canvas, inspector, Library, the agent). Edit opens a draft; Update makes it the saved
 * workflow (the version before it is kept); Discard goes back to the saved one (the draft is
 * kept too). Restore brings back any kept version.
 */
import { useState } from 'react';
import { editor, useEditor } from '../store/editor';
import { keepVersion } from '../store/persist';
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
  st.commitDraft();
  st.toast('Updated the workflow. The version before it is kept under Versions.');
}

export function discard(): void {
  const st = editor().getState();
  if (!st.draft) return;
  st.discardDraft();
  st.toast("Discarded the draft: back to your saved workflow. The draft is kept under Versions.");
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
  if (!draft) return null;
  return (
    <div className="fb-draftbar" role="status">
      <span className="x-pill">✎ Editing</span>
      <span className="x-t">
        {changed ? 'You are looking at a draft with unsaved changes.' : 'Everything in this workflow can be changed now, by you and the agent.'} Your saved workflow stays as it was until you press Update workflow.
      </span>
    </div>
  );
}

/** Kept versions, newest first, each with Restore. */
export function VersionsMenu() {
  const list = useVersions();
  const draft = useEditor((s) => !!s.draft);
  const [open, setOpen] = useState(false);
  return (
    <div className="x-hist fb-versions">
      <button type="button" className="fb-btn is-quiet is-small" aria-expanded={open} disabled={!list.length} onClick={() => setOpen(!open)} title="Versions kept when you updated, discarded or opened another workflow">
        Versions{list.length ? ` (${list.length})` : ''} ▾
      </button>
      {open ? (
        <ul className="x-menu" role="menu">
          {list.map((v) => (
            <li key={v.id}>
              <button
                type="button"
                role="menuitem"
                disabled={draft}
                title={draft ? 'Update or Discard the draft first' : 'Restore this version (the current one is kept)'}
                onClick={() => {
                  setOpen(false);
                  const st = editor().getState();
                  if (st.draft) return;
                  versions.getState().set(keepVersion(st.doc, 'Before you restored an earlier version'));
                  st.replace(structuredClone(v.doc));
                  st.toast(`Restored the version from ${when(v.at)}`, true);
                }}
              >
                <span className="x-t">{v.note}</span>
                <span className="x-when">
                  {v.doc.harness?.name ?? 'workflow'} · {when(v.at)}
                </span>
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
        <strong>Locked.</strong> The agent can look and answer. Press ✎ Edit at the top to let it change the workflow.
      </span>
    </div>
  );
}
