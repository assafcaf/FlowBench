/**
 * The lock, designed (content F5, product F3): while the project is locked, the inspector reads
 * exactly as it edits. Fields stay visible, selectable and copyable but read-only (announced as
 * such); action buttons (Change agent…, Add skill…, Connect…, Delete) stay enabled and go through
 * editThen, which opens the draft and does the action. One quiet line with an Edit button replaces
 * every "Press ✎ Edit at the top" sentence.
 */
import { useEffect, useLayoutEffect, type RefObject, type SyntheticEvent } from 'react';
import { editThen } from '../ui/editGate';
import { ICON } from '../ui/icons';

/** Controls that are fields (they change a value in place): read-only while locked. */
const FIELD_CONTROLS = '.fb-seg button, .fb-stepper button, .fb-tags button, input[type="checkbox"], input[type="radio"]:not([data-free])';

/** Marks the text fields under `ref` read-only (and the button-shaped fields aria-readonly). */
export function useLockedFields(ref: RefObject<HTMLElement | null>, locked: boolean): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    for (const i of el.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input:not([type="checkbox"]):not([type="radio"]):not([data-free]), textarea')) i.readOnly = locked;
    for (const g of el.querySelectorAll<HTMLElement>('.fb-seg, .fb-stepper, .fb-tags')) {
      if (locked) g.setAttribute('aria-readonly', 'true');
      else g.removeAttribute('aria-readonly');
    }
  });
}

/** Capture handlers that keep field controls from changing anything while locked. */
export function lockGuard(locked: boolean) {
  if (!locked) return {};
  const stop = (e: SyntheticEvent) => {
    const t = e.target as HTMLElement;
    if (t.closest(FIELD_CONTROLS) && !t.closest('[data-free]')) {
      e.preventDefault();
      e.stopPropagation();
    }
  };
  return { onClickCapture: stop };
}

/** The one line a locked panel shows: what it is, and Edit. Focus moves to the first field. */
export function LockedBar({ panel }: { panel: RefObject<HTMLElement | null> }) {
  return (
    <div className="fb-lockbar" role="note">
      <span className="x-t">Read-only: the saved version</span>
      <button
        type="button"
        className="fb-btn is-small"
        onClick={() =>
          editThen(() =>
            requestAnimationFrame(() => panel.current?.querySelector<HTMLElement>('input:not([type="checkbox"]):not([type="radio"]), textarea, button:not(.fb-lockbar button)')?.focus()),
          )
        }
      >
        <span aria-hidden>{ICON.edit}</span> Edit
      </button>
    </div>
  );
}

/* ───────── F6: move between the editor's regions (accessibility F3) ───────── */

const REGIONS = ['.fb-left, .fb-lrail', '.fb-canvas', '.fb-inspector', '.fb-drawer'];
let installed = 0;

function onKey(e: KeyboardEvent): void {
  if (e.key !== 'F6' || e.altKey || e.ctrlKey || e.metaKey) return;
  const els = REGIONS.map((q) => document.querySelector<HTMLElement>(q)).filter((x): x is HTMLElement => !!x);
  if (!els.length) return;
  e.preventDefault();
  const at = els.findIndex((r) => r.contains(document.activeElement));
  const next = els[(at + (e.shiftKey ? -1 : 1) + els.length) % els.length]!;
  focusRegion(next);
}

/** Focuses a region: its selected or first focusable item, else the region itself. */
export function focusRegion(el: HTMLElement): void {
  const target =
    el.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"], .react-flow__node.selected, [aria-selected="true"][tabindex]') ??
    el.querySelector<HTMLElement>('h2[tabindex], input, textarea, button, [tabindex="0"], a[href]');
  if (!el.hasAttribute('tabindex') && !target) el.tabIndex = -1;
  (target ?? el).focus();
}

/** F6 / Shift+F6 cycle Blocks → canvas → Inspector → Problems. Safe to mount more than once. */
export function useRegionKeys(): void {
  useEffect(() => {
    if (installed++ === 0) window.addEventListener('keydown', onKey);
    return () => {
      if (--installed === 0) window.removeEventListener('keydown', onKey);
    };
  }, []);
}
