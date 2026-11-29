/**
 * One Edit for the whole project. Until it is pressed the project is view only (canvas, inspector,
 * Library, the Assistant asks first); a write button elsewhere opens the draft itself (ui/editGate.ts).
 * Edit opens a draft on top of the latest version vN; every change lands in that one draft, and
 * Save version makes it v(N+1). Discard draft goes back to vN, with Undo. An earlier version
 * opens as a draft too.
 *
 * The header shows one version identity: "vN" or "Draft · n changes" (ui/stateWords). The
 * harness version (semver) is not shown here; Save version bumps its patch and says so.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as RKeyboardEvent, type RefObject } from 'react';
import { editor, useEditor } from '../store/editor';
import { changeCount } from '../store/persist';
import { href } from '../store/route';
import { openAsDraft, useVersions, versions } from '../store/versions';
import { Icon } from '../ui/Icon';
import { DISCARD_DRAFT, draftWords, EDIT, SAVE_VERSION, versionWord } from '../ui/stateWords';
import { useChat } from './chat';

const when = (t: number) => new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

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

/** Arrow keys, Home/End and Escape for a menu button's popup (APG menu button). */
function menuKeys(e: RKeyboardEvent<HTMLElement>, close: () => void) {
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)'));
  const i = items.indexOf(document.activeElement as HTMLElement);
  const go = (j: number) => {
    e.preventDefault();
    items[(j + items.length) % items.length]?.focus();
  };
  if (e.key === 'ArrowDown') go(i + 1);
  else if (e.key === 'ArrowUp') go(i - 1);
  else if (e.key === 'Home') go(0);
  else if (e.key === 'End') go(items.length - 1);
  else if (e.key === 'Escape' || e.key === 'Tab') close();
}

/** The header's version chip and the lock.
 *  Saved: "vN ▾" and one Edit button. Drafting: "Draft · n changes ▾" and Undo / Redo.
 *  The chip's menu: Discard draft (while drafting), the versions (Open as draft), All versions. */
export function VersionControls() {
  const draft = useEditor((s) => !!s.draft);
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const running = useChat((s) => s.running);
  const list = useVersions();
  const n = useDraftChanges();
  const [open, setOpen, box] = useMenu();
  const chip = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const top = list[0];
  const v = versionWord(top?.n ?? 1);
  // Opening the menu moves focus to its first item; closing it brings focus back to the chip.
  useEffect(() => {
    if (open) pop.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
  }, [open]);
  const close = () => {
    setOpen(false);
    chip.current?.focus();
  };
  return (
    <div className="fb-vctl">
      <div className={`fb-vmenu${draft ? ' is-draft' : ''}`} ref={box}>
        <button ref={chip} type="button" className="x-vbtn" aria-expanded={open} aria-haspopup="menu" data-vstate={draft ? 'draft' : 'saved'} onClick={() => setOpen(!open)}>
          {draft ? draftWords(n) : v}
          <Icon name="menu" size={12} className="x-caret" />
        </button>
        {open ? (
          <div className="x-pop" role="menu" aria-label="Versions" ref={pop} onKeyDown={(e) => menuKeys(e, close)}>
            {draft ? (
              <div className="x-dsec">
                <button
                  type="button"
                  role="menuitem"
                  className="x-discard"
                  disabled={running}
                  onClick={() => {
                    close();
                    discard();
                  }}
                >
                  {DISCARD_DRAFT}
                </button>
              </div>
            ) : null}
            <ul>
              {list.map((x, i) => (
                <li key={x.id}>
                  <button
                    type="button"
                    role="menuitem"
                    className={i === 0 ? 'is-latest' : undefined}
                    aria-current={i === 0 || undefined}
                    disabled={draft || i === 0}
                    onClick={() => {
                      close();
                      if (!draft && i > 0) openAsDraft(x.n);
                    }}
                  >
                    <span className="x-vn">{versionWord(x.n)}</span>
                    <span className="x-when">{when(x.at)}</span>
                    <span className="x-note">{x.note}</span>
                    {i === 0 ? <span className="x-tag">latest</span> : !draft ? <span className="x-open">Open as draft</span> : null}
                  </button>
                </li>
              ))}
            </ul>
            <a role="menuitem" className="x-all" href={href({ screen: 'versions' })}>
              All versions
            </a>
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
        <button
          type="button"
          className="fb-btn is-small x-edit"
          onClick={() => {
            startEdit();
            // The Edit button goes away; focus lands on the draft chip that replaces it.
            chip.current?.focus();
          }}
        >
          {EDIT}
        </button>
      )}
    </div>
  );
}

/** The primary while a draft is open: save it as the next version. */
export function SaveVersion() {
  const running = useChat((s) => s.running);
  const next = (useVersions()[0]?.n ?? 1) + 1;
  return (
    <button type="button" className="fb-btn is-primary" disabled={running} title={running ? 'Wait for the assistant to finish, or Stop it' : `Saves as ${versionWord(next)}`} onClick={update}>
      {SAVE_VERSION}
    </button>
  );
}
