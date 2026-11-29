/** Every entity reference is a linked chip: type icon (hue) + name (--fg). */
import type { Slug, Step } from '@flowbench/schema';
import type { MouseEvent, ReactNode } from 'react';
import { editor } from '../store/editor';
import { entityHref, workflowHref } from '../store/route';
import { GlyphIcon, Icon, TypeIcon } from './Icon';
import type { IconName } from './icons';
import { ENTITY, STEP, type EntityKind, type RefKind } from './types';

export interface ChipProps {
  kind: RefKind;
  name: string;
  /** Text shown (default: name). */
  label?: string;
  missing?: boolean;
  /** An overlay the block adds on top of its agent: marked "+". */
  added?: boolean;
  /** For kind "workflow": the workflow id to open (name is the display name). */
  id?: Slug;
  /** Glyph-only (tight spots such as short wires); the name moves to the tooltip. */
  compact?: boolean;
  title?: string;
  onClick?: (e: MouseEvent) => void;
  className?: string;
  trailing?: ReactNode;
}

export function Chip({ kind, name, label, missing, added, id, compact, title, onClick, className, trailing }: ChipProps) {
  const meta = kind === 'step' ? STEP.agent : ENTITY[kind as EntityKind | 'workflow'];
  const link = kind === 'workflow' ? workflowHref(id ?? name) : kind === 'step' ? undefined : entityHref(kind as EntityKind, name);
  const tip = title ?? (missing ? `${meta.word} "${name}" is not in the Library` : `${meta.word} ${label ?? name}${added ? ' · added by this block' : ''}`);
  const cls = ['fb-chip', `t-${kind}`, missing ? 'is-missing' : '', added ? 'is-added' : '', compact ? 'is-compact' : '', className ?? ''].filter(Boolean).join(' ');
  const body = (
    <>
      {added ? <span className="x-plus" aria-hidden>+</span> : null}
      <span className="x-g" style={{ color: missing ? 'var(--failed-fg)' : meta.hue }} aria-hidden>
        {missing ? <Icon name="error" size={14} /> : <TypeIcon kind={kind === 'step' ? { step: 'agent' } : { entity: kind as EntityKind | 'workflow' }} size={14} plain />}
      </span>
      {compact ? <span className="sr">{label ?? name}</span> : <span className="x-t">{label ?? name}</span>}
      {trailing}
    </>
  );
  if (!link || onClick)
    return (
      <button type="button" className={cls} title={tip} onClick={onClick}>
        {body}
      </button>
    );
  return (
    <a className={cls} href={link} title={tip} onClick={(e) => e.stopPropagation()}>
      {body}
    </a>
  );
}

/** A block as a chip: kind glyph + name; clicking selects and centres it on the canvas. */
export function StepChip({ step, workflow, compact }: { step: Pick<Step, 'id' | 'kind' | 'name'>; workflow: Slug; compact?: boolean }) {
  const meta = STEP[step.kind];
  return (
    <button
      type="button"
      className={`fb-chip t-step${compact ? ' is-compact' : ''}`}
      title={`${meta.word} "${step.name}"`}
      onClick={(e) => {
        e.stopPropagation();
        editor().getState().goToStep(workflow, step.id);
      }}
    >
      <span className="x-g" style={{ color: meta.hue }} aria-hidden>
        <TypeIcon kind={{ step: step.kind }} size={14} plain />
      </span>
      <span className="x-t">{step.name}</span>
    </button>
  );
}

/** A square type tile (Library rows, entity page head): the type icon in its hue on a soft tile. */
export function TypeTile({ kind, size = 28 }: { kind: EntityKind | 'workflow'; size?: number }) {
  const m = ENTITY[kind];
  return (
    <span className="fb-tile" style={{ width: size, height: size, color: m.hue }} aria-hidden>
      <TypeIcon kind={{ entity: kind }} size={size >= 36 ? 20 : 16} plain />
    </span>
  );
}

/** The one entity reference (design-system F6): type glyph in its hue + name in --fg, always a
 *  link to the entity; states added / missing / compact. Same component as `Chip`. */
export const EntityChip = Chip;
export type EntityChipProps = ChipProps;

export type BadgeTone = 'done' | 'failed' | 'needs' | 'running' | 'neutral';
const BADGE_ICON: Record<BadgeTone, IconName> = { done: 'check', failed: 'error', needs: 'warn', running: 'running', neutral: 'idle' };

/** A state: always icon + word, never colour alone. Tones map to the state token families.
 *  `icon` overrides the tone's icon; `glyph` (a legacy ICON string) still works. */
export function Badge({ tone = 'neutral', icon, glyph, children, title, className }: { tone?: BadgeTone; icon?: IconName; glyph?: string; children: ReactNode; title?: string; className?: string }) {
  return (
    <span className={['fb-badge', tone === 'neutral' ? '' : `is-${tone}`, className ?? ''].filter(Boolean).join(' ')} title={title}>
      <span className="x-g" aria-hidden>
        {glyph && !icon ? <GlyphIcon glyph={glyph} size={12} /> : <Icon name={icon ?? BADGE_ICON[tone]} size={12} />}
      </span>
      {children}
    </span>
  );
}

/** Neutral metadata (a tool, "managed", a target): no hue, not a link. `tone` marks permission rules. */
export function Tag({ children, mono, tone, title, className }: { children: ReactNode; mono?: boolean; tone?: 'deny' | 'ask' | 'allow'; title?: string; className?: string }) {
  return (
    <span className={['fb-tag', mono ? 'is-mono' : '', tone ? `is-${tone}` : '', className ?? ''].filter(Boolean).join(' ')} title={title}>
      {children}
    </span>
  );
}

/** A tool or permission rule: not a Library entity, so a plain mono tag (no hue). Delegates to Tag. */
export function Token({ children, tone }: { children: ReactNode; tone?: 'deny' | 'ask' | 'allow' }) {
  return (
    <Tag mono tone={tone} className="fb-token">
      {children}
    </Tag>
  );
}
