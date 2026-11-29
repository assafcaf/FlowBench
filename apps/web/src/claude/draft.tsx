/**
 * One Edit for the whole project. Until it is pressed the project is view only (canvas, inspector,
 * Library, the Assistant); a write button elsewhere opens the draft itself (ui/editGate.ts).
 * Edit opens a draft on top of the latest version vN; every change lands in that one draft, and
 * Save version makes it v(N+1). Discard draft goes back to vN, with Undo. An earlier version
 * opens as a draft too.
 *
 * The header shows one version identity: "vN" (view only) or "Draft · n changes on vN". The
 * harness version (semver) is not shown here; Save version bumps its patch and says so.
 */
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { editor, useEditor } from '../store/editor';
import { changeCount } from '../store/persist';
import { useVersions, versions } from '../store/versions';
import { Icon } from '../ui/Icon';
import { useChat } from './chat';

const when = (t: number) => new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

export function startEdit(): void {
  editor().getState().startDraft();
}

/** Number of the latest saved version (1 before any is recorded). */
const latest = () => versions.getState().list[0]?.n ?? 1;

export function update(): void {
  const st = editor().getState();
  if (!st.draft) return;
  const changed = st.doc !== st.draft.base;
  st.commitDraft();
  st.toast(changed ? `Saved v${latest()} · harness ${editor().getState().doc.harness.version}` : `No changes: still v${latest()}.`);
}

export function discard(): void {
  const st = editor().getState();
  if (!st.draft) return;
  const changed = st.doc !== st.draft.base;
  st.discardDraft();
  const v = `v${latest()}`;
  if (!changed) return st.toast(`Closed the draft: still ${v}.`);
  st.toast(`Discarded the draft · back to ${v}`, {
    label: 'Undo',
    run: () => {
      const s = editor().getState();
      s.toast(s.restoreDraft() ? 'The draft is back.' : 'The draft can no longer be restored.');
    },
  });
}

/** Changes in the open draft (0 when none is open). */
export function useDraftChanges(): number {
  const doc = useEditor((s) => s.doc);
  const base = useEditor((s) => s.draft?.base);
  return useMemo(() => (base ? changeCount(base, doc) : 0), [base, doc]);
}

function useMenu(): [boolean, (v: boolean) => void, RefObject<HTMLDivElement | null>] {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const route = useEditor((s) => s.route);
  useEffect(() => setOpen(false), [route]);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  return [open, setOpen, box];
}

/** The header's version identity and the lock.
 *  View only: the versions icon + "vN" (the versions menu) and a "View only · Edit" chip.
 *  Editing: the pencil + "Draft · n changes on vN" (versions, Discard draft) and Undo / Redo. */
export function VersionControls() {
  const draft = useEditor((s) => !!s.draft);
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const running = useChat((s) => s.running);
  const list = useVersions();
  const n = useDraftChanges();
  const [open, setOpen, box] = useMenu();
  const top = list[0];
  const v = `v${top?.n ?? 1}`;
  const label = draft ? (
    <>
      <Icon name="edit" size={14} /> Draft{n ? ` · ${plural(n, 'change')}` : ''} on {v}
    </>
  ) : (
    <>
      <Icon name="versions" size={14} /> {v}
    </>
  );
  return (
    <div className="fb-vctl">
      <div className={`fb-vmenu${draft ? ' is-draft' : ''}`} ref={box}>
        <button
          type="button"
          className="x-vbtn"
          aria-expanded={open}
          aria-haspopup="menu"
          data-vstate={draft ? 'draft' : 'saved'}
          onClick={() => setOpen(!open)}
          title={draft ? `A draft of the whole project on top of ${v}: nothing is saved until Save version` : `The project's saved version. Every Save version makes the next one`}
        >
          {label}
          <Icon name="menu" size={12} className="x-caret" />
        </button>
        {open ? (
          <div className="x-pop" role="menu" aria-label="Versions">
            {draft ? (
              <div className="x-dsec">
                <button
                  type="button"
                  role="menuitem"
                  className="x-discard"
                  disabled={running}
                  title={running ? 'Wait for the assistant to finish, or Stop it' : `Drop the draft and go back to ${v}; Undo brings it back`}
                  onClick={() => {
                    setOpen(false);
                    discard();
                  }}
                >
                  Discard draft · back to {v}
                </button>
              </div>
            ) : null}
            <div className="x-ph">Versions of the project</div>
            <ul>
              {list.map((x, i) => (
                <li key={x.id}>
                  <button
                    type="button"
                    role="menuitem"
                    className={i === 0 ? 'is-latest' : undefined}
                    aria-current={i === 0 || undefined}
                    disabled={draft || i === 0}
                    title={i === 0 ? 'The latest version: what is saved now' : draft ? 'Save or discard the draft first' : `Open v${x.n} as a draft; Save version makes it v${(top?.n ?? 0) + 1}`}
                    onClick={() => {
                      setOpen(false);
                      const st = editor().getState();
                      if (st.draft || i === 0) return;
                      st.startDraft();
                      const doc = structuredClone(x.doc);
                      // The harness version only goes forward: the restored draft keeps the latest one.
                      doc.harness = { ...doc.harness, version: st.doc.harness.version };
                      st.applyAgent(doc, `restore-v${x.n}`);
                      st.toast(`v${x.n} is open as a draft. Save version makes it v${(top?.n ?? 0) + 1}.`);
                    }}
                  >
                    <span className="x-vn">v{x.n}</span>
                    <span className="x-when">{when(x.at)}</span>
                    <span className="x-note">{x.note}</span>
                    {i === 0 ? <span className="x-tag">Latest</span> : !draft ? <span className="x-open">Open as draft</span> : null}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
      {draft ? (
        <div className="fb-undo">
          <button type="button" className="fb-btn is-quiet is-small" disabled={!canUndo} onClick={() => editor().getState().undo()} title="Undo (Ctrl+Z)" aria-label="Undo">
            <Icon name="undo" />
          </button>
          <button type="button" className="fb-btn is-quiet is-small" disabled={!canRedo} onClick={() => editor().getState().redo()} title="Redo (Ctrl+Shift+Z)" aria-label="Redo">
            <Icon name="redo" />
          </button>
        </div>
      ) : (
        <span className="fb-lock" role="status">
          <span className="x-l">View only</span>
          <button type="button" className="x-edit" onClick={startEdit} title="Open a draft of the whole project (workflows, Library, settings); nothing is saved until Save version">
            <Icon name="edit" size={14} /> Edit
          </button>
        </span>
      )}
    </div>
  );
}

/** The primary while a draft is open: save it as the next version. */
export function SaveVersion() {
  const running = useChat((s) => s.running);
  const next = (useVersions()[0]?.n ?? 1) + 1;
  return (
    <button
      type="button"
      className="fb-btn is-primary"
      disabled={running}
      title={running ? 'Wait for the assistant to finish, or Stop it' : `Save the whole project (workflows, Library, settings) as v${next}; the harness version goes up by one patch`}
      onClick={update}
    >
      Save version
    </button>
  );
}

/** Above the Assistant's message box: view only (with Edit) or editing the draft. */
export function ModeRow() {
  const draft = useEditor((s) => !!s.draft);
  const available = useChat((s) => s.available);
  if (available === false) return null;
  return draft ? (
    <div className="x-mode is-edit" role="status">
      <span>
        <Icon name="edit" size={14} /> Editing the draft: the assistant's changes land on the canvas.
      </span>
    </div>
  ) : (
    <div className="x-mode" role="status">
      <span className="fb-lock is-inline">
        <span className="x-l">View only</span>
        <button type="button" className="x-edit" onClick={startEdit} title="Open a draft so the assistant can change the project">
          <Icon name="edit" size={14} /> Edit
        </button>
      </span>
      <span className="x-h">The assistant can look and answer.</span>
    </div>
  );
}
