/**
 * The one reference (round 4, system F1): a 22px chip, the type icon in its hue + the name in --fg.
 * Two faces of one drawing: `Chip` (a Library entity or a workflow; a link to it) and `StepChip`
 * (a block of this workflow; selects it). Both have the same states: `inert` (shown inside a row
 * that is itself the control: a picker option, a form head), `trailing` (a ▾ when the chip is a
 * picker trigger), `missing`, `added`, `compact`. A reference never changes shape between view and
 * edit: edit only adds the ▾.
 */
import type { Slug, Step, StepKind } from '@flowbench/schema';
import type { MouseEvent, ReactNode } from 'react';
import { editor, useEditor } from '../store/editor';
import { nameOf } from '../store/names';
import { entityHref, workflowHref } from '../store/route';
import { GlyphIcon, Icon, TypeIcon, type TypeIconKind } from './Icon';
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
  /** Drawn, not interactive: the surrounding row is the control. */
  inert?: boolean;
  title?: string;
  onClick?: (e: MouseEvent) => void;
  className?: string;
  trailing?: ReactNode;
  /** The trigger of a picker: draws the ▾ after the name. */
  picks?: boolean;
  'aria-label'?: string;
}

/** The face every chip shares: [+] icon (hue on the icon only) · name · [quiet detail] · [▾]. */
function Face({ icon, text, missing, added, compact, detail, trailing, picks }: { icon: TypeIconKind; text: string; missing?: boolean; added?: boolean; compact?: boolean; detail?: string; trailing?: ReactNode; picks?: boolean }) {
  return (
    <>
      {added ? (
        <span className="x-plus" aria-hidden>
          +
        </span>
      ) : null}
      <span className="x-g" aria-hidden>
        {missing ? <Icon name="error" size={14} /> : <TypeIcon kind={icon} size={14} />}
      </span>
      {compact ? <span className="sr">{text}</span> : <span className="x-t">{text}</span>}
      {detail ? <code className="x-d">{detail}</code> : null}
      {trailing}
      {picks ? <Icon name="menu" size={14} className="x-pick" /> : null}
    </>
  );
}

const iconOf = (kind: RefKind): TypeIconKind => (kind === 'step' ? { step: 'agent' } : { entity: kind as EntityKind | 'workflow' });

const chipClass = (
  kind: string,
  o: {
    missing?: boolean;
    added?: boolean;
    compact?: boolean;
    inert?: boolean;
    className?: string;
  },
) => ['fb-chip', `t-${kind}`, o.missing ? 'is-missing' : '', o.added ? 'is-added' : '', o.compact ? 'is-compact' : '', o.inert ? 'is-static' : '', o.className ?? ''].filter(Boolean).join(' ');

export function Chip({ kind, name, label, missing, added, id, compact, inert, title, onClick, className, trailing, picks, 'aria-label': ariaLabel }: ChipProps) {
  const meta = kind === 'step' ? STEP.agent : ENTITY[kind as EntityKind | 'workflow'];
  const link = kind === 'workflow' ? workflowHref(id ?? name) : kind === 'step' ? undefined : entityHref(kind as EntityKind, name);
  const tip = title ?? (missing ? `${meta.word} "${name}" is not in the Library` : compact || added ? `${meta.word} ${label ?? name}${added ? ' · added by this block' : ''}` : undefined);
  const cls = chipClass(kind, { missing, added, compact, inert, className });
  const body = <Face icon={iconOf(kind)} text={label ?? name} missing={missing} added={added} compact={compact} trailing={trailing} picks={picks} />;
  if (inert)
    return (
      <span className={cls} title={tip}>
        {body}
      </span>
    );
  if (!link || onClick)
    return (
      <button type="button" className={cls} title={tip} aria-label={ariaLabel} aria-haspopup={picks ? 'dialog' : undefined} onClick={onClick}>
        {body}
      </button>
    );
  return (
    <a className={cls} href={link} title={tip} aria-label={ariaLabel} onClick={(e) => e.stopPropagation()}>
      {body}
    </a>
  );
}

/** A block as a chip: kind icon + name (+ a port in --fg-3). By default clicking selects and
 *  centres the block on the canvas; `onClick` replaces that (a port row opens its connection). */
export function StepChip({
  step,
  workflow,
  compact,
  inert,
  port,
  picks,
  onClick,
  title,
  className,
  'aria-label': ariaLabel,
}: {
  step: Pick<Step, 'id' | 'kind' | 'name'>;
  workflow: Slug;
  compact?: boolean;
  inert?: boolean;
  /** The port at this end, drawn as quiet mono after the name. */
  port?: string;
  picks?: boolean;
  onClick?: () => void;
  title?: string;
  className?: string;
  'aria-label'?: string;
}) {
  const kind: StepKind = step.kind;
  const doc = useEditor((s) => s.doc);
  // The name the block shows (ADR-0052); a name passed in (a block that is gone) is used as given.
  const name = step.name ?? nameOf(doc, workflow, step.id);
  const tip = title ?? `${STEP[kind].word} "${name}"`;
  const cls = chipClass('step', { compact, inert, className });
  const body = <Face icon={{ step: kind }} text={name} compact={compact} detail={port} picks={picks} />;
  if (inert)
    return (
      <span className={cls} title={tip}>
        {body}
      </span>
    );
  return (
    <button
      type="button"
      className={cls}
      title={tip}
      aria-label={ariaLabel}
      aria-haspopup={picks ? 'dialog' : undefined}
      onClick={(e) => {
        e.stopPropagation();
        if (onClick) onClick();
        else editor().getState().goToStep(workflow, step.id);
      }}
    >
      {body}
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
