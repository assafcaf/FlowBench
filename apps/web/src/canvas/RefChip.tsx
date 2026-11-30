/**
 * What a reference on the canvas opens. A reference on a card is plain text, part of what you
 * select (a click selects the block); Ctrl/⌘-click opens the entity it names (`data-href`). The
 * inspector shows the same references as real links.
 */
import type { Slug } from '@flowbench/schema';
import { entityHref, workflowHref } from '../store/route';
import type { EntityKind, RefKind } from '../ui/types';

export function refHref(kind: RefKind, name: string, id?: Slug): string | undefined {
  if (kind === 'step') return undefined;
  return kind === 'workflow' ? workflowHref(id ?? name) : entityHref(kind as EntityKind, name);
}

/** Ctrl/⌘-click on a reference inside the canvas: open its entity. Returns true when it did. */
export function openChipAt(e: { ctrlKey: boolean; metaKey: boolean; target: EventTarget | null }): boolean {
  if (!(e.ctrlKey || e.metaKey)) return false;
  const el = (e.target as Element | null)?.closest?.('[data-href]');
  const h = el?.getAttribute('data-href');
  if (!h) return false;
  location.hash = h;
  return true;
}
