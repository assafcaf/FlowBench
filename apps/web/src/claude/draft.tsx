/**
 * Protecting the workflow from the agent: it may change the workflow only after the person
 * presses Edit, and then only a draft. Update makes the draft the saved workflow (the version
 * before it is kept); Discard goes back to the saved one (the draft is kept too). Restore brings
 * back any kept version.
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

/** The bar over the content while a draft is open: what is on screen is not saved yet. */
export function DraftBar() {
  const draft = useEditor((s) => s.draft);
  const changed = useEditor((s) => (s.draft ? s.doc !== s.draft.base : false));
  if (!draft) return null;
  return (
    <div className="fb-draftbar" role="status">
      <span className="x-pill">✎ Draft</span>
      <span className="x-t">
        {changed ? 'You are looking at the draft the agent is editing.' : 'Edit is on: the agent may change this workflow.'} Your saved workflow stays as it was until you press Update.
      </span>
      <span className="x-acts">
        <VersionsMenu />
        <DraftActions />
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
  const running = useChat((s) => s.running);
  if (available === false) return null;
  return draft ? (
    <div className="x-mode is-edit" role="status">
      <span>
        <strong>Editing a draft.</strong> Changes show on the canvas; your saved workflow is kept until Update.
      </span>
      <span className="x-acts">
        <DraftActions />
      </span>
    </div>
  ) : (
    <div className="x-mode" role="status">
      <span>
        <strong>Read-only.</strong> The agent can look and answer, not change the workflow.
      </span>
      <button type="button" className="fb-btn is-small" onClick={startEdit} disabled={running} title="Let the agent change the workflow, in a draft you review">
        ✎ Edit
      </button>
    </div>
  );
}
