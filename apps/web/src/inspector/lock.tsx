/**
 * F6 / Shift+F6 move between the editor's regions (accessibility F3). The lock itself is the
 * inspector's LockedCtx (common.tsx): while view only, values render as text and no write is offered.
 */
import { useEffect } from 'react';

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
