/**
 * One Edit for the whole project. Until it is pressed every editable page (canvas, inspector,
 * Library, Project settings; the Assistant asks first) is view only. A write button pressed while
 * locked opens the draft and says so (ui/editGate.ts); typing never does.
 * Edit opens a draft on top of the latest version vN; every change lands in that one draft, and
 * Save version makes it v(N+1). Discard draft goes back to vN, with Undo. An earlier version
 * opens as a draft too.
 *
 * The header shows one version identity: "vN" or "Draft · n changes" (ui/stateWords), with its
 * menu and Edit only on pages that have something to edit (route.isEditable); elsewhere the word
 * alone. While drafting, the menu lists what changed (each a link to it), Discard draft last. The
 * harness version (semver) is not named here: it lives in Project settings and Compile.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as RKeyboardEvent, type RefObject } from 'react';
import { editor, useEditor } from '../store/editor';
import { changeCount, draftChanges, type DraftChange } from '../store/persist';
import { entityHref, href, isEditable, stepHref, wireHref, workflowHref } from '../store/route';
import type { EntityKind } from '../ui/types';
import { COLLECTION } from '../ui/types';
import { openAsDraft, useVersions, versions } from '../store/versions';
import { Icon } from '../ui/Icon';
import { DISCARD_DRAFT, draftWords, EDIT, SAVE_VERSION, versionWord } from '../ui/stateWords';
import { useChat } from './chat';

const when = (t: number) => new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export function startEdit(): void {
  const st = editor().getState();
  st.startDraft();
  // A "View only" toast from before Edit no longer holds.
  if (st.ui.toast?.action?.label === 'Edit') st.setUi({ toast: null });
}

/** Number of the latest saved version (1 before any is recorded). */
const latest = () => versions.getState().list[0]?.n ?? 1;

export function update(): void {
  const st = editor().getState();
  if (!st.draft) return;
  const changed = changeCount(st.draft.base, st.doc) > 0;
  st.commitDraft();
  // The harness version (semver) lives in Settings and Compile; the toast names the version only.
  st.toast(changed ? `Saved ${versionWord(latest())}` : `No changes: still ${versionWord(latest())}.`);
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

/** What the open draft changed (empty when none is open): the menu's rows and the chip's count. */
export function useDraftChangeList(): DraftChange[] {
  const doc = useEditor((s) => s.doc);
  const base = useEditor((s) => s.draft?.base);
  return useMemo(() => (base ? draftChanges(base, doc) : []), [base, doc]);
}

/** Changes in the open draft (0 when none is open). */
export const useDraftChanges = (): number => useDraftChangeList().length;

const KIND_OF = Object.fromEntries(Object.entries(COLLECTION).map(([k, v]) => [v, k])) as Record<string, EntityKind>;

/** Where a change lives, as a link (null: it is gone). */
function changeHref(to: DraftChange['to']): string | null {
  if (!to) return null;
  switch (to.kind) {
    case 'workflow':
      return workflowHref(to.workflow);
    case 'step':
      return stepHref(to.workflow, to.step);
    case 'wire':
      return wireHref(to.workflow, to.wire);
    case 'entity':
      return KIND_OF[to.collection] ? entityHref(KIND_OF[to.collection]!, to.name) : null;
    case 'settings':
      return href({ screen: 'project' });
  }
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
 *  The chip's menu, saved: the versions (Open as draft) and All versions. Drafting: what changed,
 *  each a link to it, then Discard draft last. On a page with nothing to edit: the word only. */
export function VersionControls() {
  const draft = useEditor((s) => !!s.draft);
  const editable = useEditor((s) => isEditable(s.route));
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const running = useChat((s) => s.running);
  const list = useVersions();
  const changes = useDraftChangeList();
  const [open, setOpen, box] = useMenu();
  const chip = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const top = list[0];
  const v = versionWord(top?.n ?? 1);
  const word = draft ? draftWords(changes.length) : v;
  // Opening the menu moves focus to its first item; closing it brings focus back to the chip.
  useEffect(() => {
    if (open) pop.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
  }, [open]);
  const close = () => {
    setOpen(false);
    chip.current?.focus();
  };
  if (!editable)
    return (
      <span className={`fb-vword${draft ? ' is-draft' : ''}`} data-vstate={draft ? 'draft' : 'saved'}>
        {word}
      </span>
    );
  return (
    <div className="fb-vctl">
      <div className={`fb-vmenu${draft ? ' is-draft' : ''}`} ref={box}>
        <button ref={chip} type="button" className="x-vbtn" aria-expanded={open} aria-haspopup="menu" data-vstate={draft ? 'draft' : 'saved'} onClick={() => setOpen(!open)}>
          {word}
          <Icon name="menu" size={12} className="x-caret" />
        </button>
        {open ? (
          <div className="x-pop" role="menu" aria-label={draft ? 'Draft' : 'Versions'} ref={pop} onKeyDown={(e) => menuKeys(e, close)}>
            {draft ? (
              <>
                {changes.length ? (
                  <ul className="x-changes">
                    {changes.map((c, i) => {
                      const to = changeHref(c.to);
                      return (
                        <li key={i}>
                          {to ? (
                            <a role="menuitem" className="x-chg" href={to} onClick={() => setOpen(false)}>
                              {c.label}
                            </a>
                          ) : (
                            <span className="x-chg is-gone">{c.label}</span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="x-none">No changes yet</p>
                )}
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
              </>
            ) : (
              <>
                <ul>
                  {list.map((x, i) => (
                    <li key={x.id}>
                      <button
                        type="button"
                        role="menuitem"
                        className={i === 0 ? 'is-latest' : undefined}
                        aria-current={i === 0 || undefined}
                        disabled={i === 0}
                        onClick={() => {
                          close();
                          if (i > 0) openAsDraft(x.n);
                        }}
                      >
                        <span className="x-vn">{versionWord(x.n)}</span>
                        <span className="x-when">{when(x.at)}</span>
                        <span className="x-note">{x.note}</span>
                        {i === 0 ? <span className="x-tag">latest</span> : <span className="x-open">Open as draft</span>}
                      </button>
                    </li>
                  ))}
                </ul>
                <a role="menuitem" className="x-all" href={href({ screen: 'versions' })}>
                  All versions
                </a>
              </>
            )}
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
