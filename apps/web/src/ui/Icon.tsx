/**
 * The one way to draw an icon (round 2, design-system F1). `Icon` draws a shell/action icon by
 * name (ui/icons.ts), `TypeIcon` an entity type or block kind (ui/types.ts) in its hue. Both are
 * inline SVG from ui/iconset.ts: one family, 24-unit grid, a 1.5 px stroke at any size,
 * `currentColor`. Screens use these and never a raw glyph.
 */
import type { StepKind } from '@flowbench/schema';
import type { CSSProperties, ReactNode } from 'react';
import { ICON, type IconName } from './icons';
import { SHELL_DRAW, STEP_DRAW, TYPE_DRAW, type Drawing } from './iconset';
import { ENTITY, STEP, type EntityKind } from './types';

/** The stroke in grid units that renders as 1.5 px at this size (1.25 px below 14 px). */
const strokeFor = (size: number) => ((size < 14 ? 1.25 : 1.5) * 24) / size;

function Svg({ draw, size, title, className, style }: { draw: Drawing; size: number; title?: string; className: string; style?: CSSProperties }) {
  return (
    <svg
      className={className}
      style={style}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeFor(size)}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      {title ? <title>{title}</title> : null}
      {draw.map((s, i) => {
        if (typeof s === 'string') return <path key={i} d={s} />;
        const fill = s.fill ? { fill: 'currentColor', stroke: 'none' } : undefined;
        if ('c' in s) return <circle key={i} cx={s.c[0]} cy={s.c[1]} r={s.c[2]} {...fill} />;
        if ('r' in s) return <rect key={i} x={s.r[0]} y={s.r[1]} width={s.r[2]} height={s.r[3]} rx={s.r[4]} {...fill} />;
        return <path key={i} d={s.d} {...fill} />;
      })}
    </svg>
  );
}

export function Icon({ name, size = 16, title, className }: { name: IconName; size?: number; title?: string; className?: string }) {
  return <Svg draw={SHELL_DRAW[name]} size={size} title={title} className={`fb-icon${className ? ` ${className}` : ''}`} />;
}

export type TypeIconKind = { entity: EntityKind | 'workflow' } | { step: StepKind };

/** An entity type or block kind: its own drawing, in its type hue (the hue never goes on text). */
export function TypeIcon({ kind, size = 16, plain, className, title }: { kind: TypeIconKind; size?: number; plain?: boolean; className?: string; title?: string }) {
  const meta = 'entity' in kind ? ENTITY[kind.entity] : STEP[kind.step];
  const draw = 'entity' in kind ? TYPE_DRAW[kind.entity] : STEP_DRAW[kind.step];
  return <Svg draw={draw} size={size} title={title} className={`fb-icon fb-ticon${className ? ` ${className}` : ''}`} style={plain ? undefined : { color: meta.hue }} />;
}

/* ───────── glyph strings from older call sites ───────── */

type Found = { icon: IconName } | { type: TypeIconKind };
const BY_GLYPH = new Map<string, Found>();
for (const [k, m] of Object.entries(ENTITY)) BY_GLYPH.set(m.glyph, { type: { entity: k as EntityKind | 'workflow' } });
for (const [k, m] of Object.entries(STEP)) BY_GLYPH.set(m.glyph, { type: { step: k as StepKind } });
for (const [k, g] of Object.entries(ICON)) BY_GLYPH.set(g, { icon: k as IconName });

/** The icon a legacy glyph string stands for (ENTITY/STEP `.glyph`, an ICON value), if any. */
export const iconOfGlyph = (g: string): Found | undefined => BY_GLYPH.get(g);

/**
 * Draws whatever a component prop received: a React node as is, a glyph string from ENTITY / STEP
 * / ICON as its SVG (so `glyph={ENTITY.skill.glyph}` keeps working while callers move onto
 * TypeIcon), anything else as text. `color` is the hue for a type glyph (else currentColor).
 */
export function GlyphIcon({ glyph, size = 16, plain }: { glyph: ReactNode; size?: number; plain?: boolean }) {
  if (typeof glyph !== 'string') return <>{glyph}</>;
  const f = BY_GLYPH.get(glyph);
  if (!f) return <>{glyph}</>;
  return 'icon' in f ? <Icon name={f.icon} size={size} /> : <TypeIcon kind={f.type} size={size} plain={plain} />;
}

/** Either kind of icon, as data (an origin, a file in a tree): a type in its hue, or a shell icon. */
export type AnyIconKind = TypeIconKind | { icon: IconName };
export function AnyIcon({ of, size = 16, plain, className }: { of: AnyIconKind; size?: number; plain?: boolean; className?: string }) {
  return 'icon' in of ? <Icon name={of.icon} size={size} className={className} /> : <TypeIcon kind={of} size={size} plain={plain} className={className} />;
}
