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

/** The inside of every chip: type icon (hue on the icon only) + name in --fg. Shared by Chip and,
 *  next, the canvas's inert RefChip so all chips are one drawing. */
export function ChipBody({ kind, name, label, missing, added, compact, trailing }: Pick<ChipProps, 'kind' | 'name' | 'label' | 'missing' | 'added' | 'compact' | 'trailing'>) {
  const meta = kind === 'step' ? STEP.agent : ENTITY[kind as EntityKind | 'workflow'];
  return (
    <>
      {added ? (
        <span className="x-plus" aria-hidden>
          +
        </span>
      ) : null}
      <span className="x-g" style={{ color: missing ? 'var(--failed-fg)' : meta.hue }} aria-hidden>
        {missing ? <Icon name="error" size={14} /> : <TypeIcon kind={kind === 'step' ? { step: 'agent' } : { entity: kind as EntityKind | 'workflow' }} size={14} plain />}
      </span>
      {compact ? <span className="sr">{label ?? name}</span> : <span className="x-t">{label ?? name}</span>}
      {trailing}
    </>
  );
}

export function Chip({ kind, name, label, missing, added, id, compact, title, onClick, className, trailing }: ChipProps) {
  const meta = kind === 'step' ? STEP.agent : ENTITY[kind as EntityKind | 'workflow'];
  const link = kind === 'workflow' ? workflowHref(id ?? name) : kind === 'step' ? undefined : entityHref(kind as EntityKind, name);
  const tip = title ?? (missing ? `${meta.word} "${name}" is not in the Library` : compact || added ? `${meta.word} ${label ?? name}${added ? ' · added by this block' : ''}` : undefined);
  const cls = ['fb-chip', `t-${kind}`, missing ? 'is-missing' : '', added ? 'is-added' : '', compact ? 'is-compact' : '', className ?? ''].filter(Boolean).join(' ');
  const body = <ChipBody kind={kind} name={name} label={label} missing={missing} added={added} compact={compact} trailing={trailing} />;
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

/** @deprecated No tiles (design-system F5: hue on the icon only, never on a surface). Draws the
 *  bare type icon (20 px at `size` ≥ 36, else 16); use <TypeIcon> directly. */
export function TypeTile({ kind, size = 28 }: { kind: EntityKind | 'workflow'; size?: number }) {
  return (
    <span className="fb-tile" aria-hidden>
      <TypeIcon kind={{ entity: kind }} size={size >= 36 ? 20 : 16} />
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
 *  `icon` overrides the tone's icon; `glyph` is deprecated (a legacy ICON value, drawn as its SVG). */
export function Badge({ tone = 'neutral', icon, glyph, children, title, className }: { tone?: BadgeTone; icon?: IconName; glyph?: string; children: ReactNode; title?: string; className?: string }) {
  return (
    <span className={['fb-badge', tone === 'neutral' ? '' : `is-${tone}`, className ?? ''].filter(Boolean).join(' ')} title={title}>
      <span className="x-g" aria-hidden>
        {glyph && !icon ? <GlyphIcon glyph={glyph} size={14} /> : <Icon name={icon ?? BADGE_ICON[tone]} size={14} />}
      </span>
      {children}
    </span>
  );
}

/** Neutral metadata (a model, a format, "template"): quiet secondary text, not a box. `tone` marks permission rules. */
export function Tag({ children, mono, tone, title, className }: { children: ReactNode; mono?: boolean; tone?: 'deny' | 'ask' | 'allow'; title?: string; className?: string }) {
  return (
    <span className={['fb-tag', mono ? 'is-mono' : '', tone ? `is-${tone}` : '', className ?? ''].filter(Boolean).join(' ')} title={title}>
      {children}
    </span>
  );
}

/** A tool or permission rule: code, so a quiet mono token (no hue, not a link). */
export function Token({ children, tone }: { children: ReactNode; tone?: 'deny' | 'ask' | 'allow' }) {
  return <span className={['fb-token', tone ? `is-${tone}` : ''].filter(Boolean).join(' ')}>{children}</span>;
}
