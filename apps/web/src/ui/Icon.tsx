/**
 * The one way to draw an icon (design-system F1). `Icon` draws a shell/action icon by name
 * (ui/icons.ts), `TypeIcon` an entity type or block kind (ui/types.ts) in its hue. Both are inline
 * SVG from ui/iconset.ts via ui/svg.tsx: one family, 24-unit grid, 1.5 px stroke, `currentColor`,
 * three sizes (14 inline, 16 controls, 20 page heads). Screens never draw a raw glyph.
 */
import type { StepKind } from '@flowbench/schema';
import type { ReactNode } from 'react';
import { glyphText } from './glyph';
import { ICON, type IconName } from './icons';
import { SHELL_DRAW, STEP_DRAW, TYPE_DRAW } from './iconset';
import { Svg } from './svg';
import { ENTITY, STEP, type EntityKind } from './types';

export { ICON_SIZES, iconSize, type IconSize } from './svg';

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

/** Either kind of icon, as data (an origin, a file in a tree): a type in its hue, or a shell icon. */
export type AnyIconKind = TypeIconKind | { icon: IconName };
export function AnyIcon({ of, size = 16, plain, className }: { of: AnyIconKind; size?: number; plain?: boolean; className?: string }) {
  return 'icon' in of ? <Icon name={of.icon} size={size} className={className} /> : <TypeIcon kind={of} size={size} plain={plain} className={className} />;
}

/* ───────── legacy glyph values ───────── */

type Found = { icon: IconName } | { type: TypeIconKind };
let byGlyph: Map<string, Found> | undefined;
const lookup = () => {
  if (byGlyph) return byGlyph;
  byGlyph = new Map();
  for (const [k, m] of Object.entries(ENTITY)) byGlyph.set(glyphText(m.glyph), { type: { entity: k as EntityKind | 'workflow' } });
  for (const [k, m] of Object.entries(STEP)) byGlyph.set(glyphText(m.glyph), { type: { step: k as StepKind } });
  for (const [k, g] of Object.entries(ICON)) byGlyph.set(glyphText(g), { icon: k as IconName });
  return byGlyph;
};

/** @deprecated The icon a legacy glyph value (ENTITY/STEP `.glyph`, an ICON value) stands for. */
export const iconOfGlyph = (g: unknown): Found | undefined => lookup().get(glyphText(g));

/**
 * @deprecated Use <Icon name> or <TypeIcon kind>. Draws whatever a legacy prop received as SVG: a
 * glyph value or glyph string from ENTITY / STEP / ICON as its icon at `size`, any other React node
 * as is. An unknown string draws nothing visible (it stays for screen readers), never a glyph.
 */
export function GlyphIcon({ glyph, size = 16, plain }: { glyph: ReactNode; size?: number; plain?: boolean }) {
  const f = typeof glyph === 'string' || (glyph && typeof glyph === 'object' && 'glyphText' in glyph) ? iconOfGlyph(glyph) : undefined;
  if (f) return 'icon' in f ? <Icon name={f.icon} size={size} /> : <TypeIcon kind={f.type} size={size} plain={plain} />;
  if (typeof glyph === 'string') return <span className="sr">{glyph}</span>;
  return <>{glyph}</>;
}
