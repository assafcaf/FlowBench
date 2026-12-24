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
import { useEffect, useMemo, useRef, useState } from 'react';
import { editor, useEditor } from '../store/editor';
import { draftChanges, layoutOnly, type DraftChange } from '../store/persist';
import { entityHref, href, isEditable, stepHref, wireHref, workflowHref } from '../store/route';
import type { EntityKind } from '../ui/types';
import { COLLECTION } from '../ui/types';
import { draftFrom, openAsDraft, useDraftFrom, useVersions, versions } from '../store/versions';
import { projects, republishVersion, useProjects } from '../store/projects';
import { Icon } from '../ui/Icon';
import { Popover } from '../ui/layer';
import { Button } from '../ui/controls';
import { useMenuKeys } from '../ui/Menu';
import { DISCARD_DRAFT, draftWords, EDIT, SAVE_VERSION, versionWord } from '../ui/stateWords';
import { useChat } from './chat';
import { notRunnableReason } from '../validate/diagnostics';

const when = (t: number) => new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export function startEdit(): void {
  const st = editor().getState();
  st.startDraft();
  // A "View only" toast from before Edit no longer holds.
  if (st.ui.toast?.action?.label === 'Edit') st.setUi({ toast: null });
}

/** The version the draft stands on (ADR-0065: the newest, unless an earlier one was opened), 1 before any is recorded. */
const latest = () => draftFrom()?.n ?? 1;

/**
 * Save version. A new version gets its number from the Registry when the publish lands, so the
 * "Saved vN" toast is said there (store/projects.ts), with the number the Registry gave; here only
 * a draft that made no version is answered. The harness version (semver) lives in Settings and
 * Compile; the toast names the version only.
 */
export function update(): void {
  const st = editor().getState();
  if (!st.draft) return;
  // ADR-0067: in a proposal, Save version publishes it; with nothing changed, the editor stays in it
  const editing = projects.getState().editing;
  if (editing && (st.doc === st.draft.base || layoutOnly(st.draft.base, st.doc))) return st.toast(`No changes in proposal ${editing.proposal} yet: nothing to publish.`);
  const saves = st.saves;
  st.commitDraft();
  if (editor().getState().saves !== saves) return;
  // P7-2: no change, but the newest version's kept plan is one this FlowBench cannot read: it is published again, unchanged
  const v = versions.getState().list[0];
  if (v?.republish !== 'plan-unreadable') return st.toast(`No changes: still ${versionWord(latest())}.`);
  republishVersion(v.n).then(
    (n) => st.toast(`Saved ${versionWord(n.n)}: ${versionWord(v.n)} published again, unchanged, with today's build.`),
    (e: unknown) => st.toast(`${versionWord(v.n)} was not published again. ${e instanceof Error ? e.message : String(e)}`),
  );
}

export function discard(): void {
  const st = editor().getState();
  if (!st.draft) return;
  const changed = st.doc !== st.draft.base;
  // ADR-0067: in a proposal, closing the draft leaves the proposal as saved (the store says so)
  if (projects.getState().editing) return st.discardDraft();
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

/** A menu's open state; a new page closes it. */
function useMenu(): [boolean, (v: boolean) => void] {
  const [open, setOpen] = useState(false);
  const route = useEditor((s) => s.route);
  useEffect(() => setOpen(false), [route]);
  return [open, setOpen];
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
  const [open, setOpen] = useMenu();
  const chip = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLElement>(null);
  const from = useDraftFrom();
  const here = from?.n ?? list[0]?.n ?? 1;
  // ADR-0065: the version the draft stands on, and its branch when it is not main
  const v = `${versionWord(here)}${from && from.branch !== 'main' ? ` · ${from.branch}` : ''}`;
  const editing = useProjects((r) => r.editing);
  const word = editing && draft ? `Proposal ${editing.proposal}${changes.length ? ` · ${changes.length === 1 ? '1 change' : `${String(changes.length)} changes`}` : ''}` : draft ? draftWords(changes.length) : v;
  // Opening the menu moves focus to its first item; closing it brings focus back to the chip.
  useEffect(() => {
    if (open) pop.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
  }, [open]);
  const close = () => {
    setOpen(false);
    chip.current?.focus();
  };
  const keys = useMenuKeys(close);
  if (!editable)
    return (
      <span className={`fb-vword${draft ? ' is-draft' : ''}`} data-vstate={draft ? 'draft' : 'saved'}>
        {word}
      </span>
    );
  return (
    <div className="fb-vctl">
      <div className={`fb-vmenu${draft ? ' is-draft' : ''}`}>
        <button ref={chip} type="button" className="x-vbtn" aria-expanded={open} aria-haspopup="menu" data-vstate={draft ? 'draft' : 'saved'} onClick={() => setOpen(!open)}>
          {word}
          <Icon name="menu" size={12} className="x-caret" />
        </button>
        {open ? (
          <Popover anchor={chip} place={{ align: 'end' }} onDismiss={() => setOpen(false)} className="x-pop" role="menu" aria-label={draft ? 'Draft' : 'Versions'} ref={pop} onKeyDown={keys}>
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
                    {editing ? 'Back to the draft' : DISCARD_DRAFT}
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
                        className={x.n === here ? 'is-latest' : undefined}
                        aria-current={x.n === here || undefined}
                        disabled={x.n === here}
                        onClick={() => {
                          close();
                          if (x.n !== here) openAsDraft(x.n);
                        }}
                      >
                        <span className="x-vn">{versionWord(x.n)}</span>
                        <span className="x-when">{when(x.at)}</span>
                        <span className="x-note">{x.note}</span>
                        {x.n === here ? <span className="x-tag">{i === 0 ? 'latest' : 'open'}</span> : <span className="x-open">Open as draft</span>}
                      </button>
                    </li>
                  ))}
                </ul>
                <a role="menuitem" className="x-all" href={href({ screen: 'versions' })}>
                  All versions
                </a>
              </>
            )}
          </Popover>
        ) : null}
      </div>
      {draft ? (
        <div className="fb-undo">
          <button type="button" className="fb-btn is-quiet is-md is-icon" disabled={!canUndo} onClick={() => editor().getState().undo()} title="Undo (Ctrl+Z)" aria-label="Undo">
            <Icon name="undo" />
          </button>
          <button type="button" className="fb-btn is-quiet is-md is-icon" disabled={!canRedo} onClick={() => editor().getState().redo()} title="Redo (Ctrl+Shift+Z)" aria-label="Redo">
            <Icon name="redo" />
          </button>
        </div>
      ) : (
        <Button
          kind="ghost"
          size="md"
          className="x-edit"
          onClick={() => {
            startEdit();
            // The Edit button goes away; focus lands on the draft chip that replaces it.
            chip.current?.focus();
          }}
        >
          {EDIT}
        </Button>
      )}
    </div>
  );
}

/** The primary while a draft is open: save it as the next version. */
export function SaveVersion() {
  const running = useChat((s) => s.running);
  const newest = useVersions()[0];
  const next = (newest?.n ?? 1) + 1;
  const why = notRunnableReason(useEditor((s) => s.doc));
  const changes = useDraftChanges();
  const editing = useProjects((r) => r.editing);
  const again = !editing && newest?.republish === 'plan-unreadable' && changes === 0;
  const saves = editing
    ? `Publishes proposal ${editing.proposal} as ${versionWord(next)} on ${editing.branch}${why ? `. It won't run yet: ${why}` : ''}`
    : again ? `No changes: publishes ${versionWord(next - 1)} again as ${versionWord(next)}, built by today's compiler (its kept plan is in a format this FlowBench cannot read)` : why ? `Saves as ${versionWord(next)}. It won't run yet: ${why}` : `Saves as ${versionWord(next)}`;
  return (
    <button type="button" className="fb-btn is-primary" disabled={running} title={running ? 'Wait for the assistant to finish, or Stop it' : saves} onClick={update}>
      {editing ? 'Publish proposal' : SAVE_VERSION}
    </button>
  );
}
