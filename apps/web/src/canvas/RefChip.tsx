/**
 * A reference chip drawn on the canvas (inside a block, on a wire). Same look as ui/Chip (type
 * glyph in its hue + name in --fg), but inert: a click selects the block or wire it sits on, so
 * the canvas never navigates away mid-edit. Ctrl/⌘-click opens the entity (`data-href`), and the
 * inspector shows the same chips as real links.
 */
import type { Slug } from '@flowbench/schema';
import { entityHref, workflowHref } from '../store/route';
import { ENTITY, STEP, type EntityKind, type RefKind } from '../ui/types';

export interface RefChipProps {
  kind: RefKind;
  name: string;
  /** For kind "workflow": the workflow id (name is the display name). */
  id?: Slug;
  missing?: boolean;
  added?: boolean;
  /** Glyph only; the name moves to the tooltip. */
  compact?: boolean;
}

export const OPEN_HINT = navigator.platform.toLowerCase().includes('mac') ? '⌘-click to open' : 'Ctrl-click to open';

export function refHref(kind: RefKind, name: string, id?: Slug): string | undefined {
  if (kind === 'step') return undefined;
  return kind === 'workflow' ? workflowHref(id ?? name) : entityHref(kind as EntityKind, name);
}

export function RefChip({ kind, name, id, missing, added, compact }: RefChipProps) {
  const meta = kind === 'step' ? STEP.agent : ENTITY[kind as EntityKind | 'workflow'];
  const link = refHref(kind, name, id);
  const tip = missing ? `${meta.word} "${name}" is not in the Library` : `${meta.word} ${name}${added ? ' · added by this block' : ''}${link ? ` · ${OPEN_HINT}` : ''}`;
  const cls = ['fb-chip', 'is-inert', `t-${kind}`, missing ? 'is-missing' : '', added ? 'is-added' : '', compact ? 'is-compact' : ''].filter(Boolean).join(' ');
  return (
    <span className={cls} title={tip} {...(link ? { 'data-href': link } : {})}>
      {added ? (
        <span className="x-plus" aria-hidden>
          +
        </span>
      ) : null}
      <span className="x-g" style={{ color: missing ? 'var(--failed-fg)' : meta.hue }} aria-hidden>
        {missing ? '✗' : meta.glyph}
      </span>
      {compact ? <span className="sr">{name}</span> : <span className="x-t">{name}</span>}
    </span>
  );
}

/** Ctrl/⌘-click on a chip inside the canvas: open its entity. Returns true when it did. */
export function openChipAt(e: { ctrlKey: boolean; metaKey: boolean; target: EventTarget | null }): boolean {
  if (!(e.ctrlKey || e.metaKey)) return false;
  const el = (e.target as Element | null)?.closest?.('[data-href]');
  const h = el?.getAttribute('data-href');
  if (!h) return false;
  location.hash = h;
  return true;
}
