/**
 * The one way to draw an icon (round 2). `Icon` draws a shell/action icon by name (ui/icons.ts),
 * `TypeIcon` an entity type or block kind (ui/types.ts) with its hue. Today they render the glyph;
 * the SVG set replaces the bodies, not the API, so screens should use these and never a raw glyph.
 */
import type { StepKind } from '@flowbench/schema';
import { ICON, type IconName } from './icons';
import { ENTITY, STEP, type EntityKind } from './types';

export function Icon({ name, size = 16, title, className }: { name: IconName; size?: number; title?: string; className?: string }) {
  return (
    <span className={`fb-icon${className ? ` ${className}` : ''}`} style={{ fontSize: size * 0.9, width: size, height: size }} aria-hidden={title ? undefined : true} title={title}>
      {ICON[name]}
    </span>
  );
}

export type TypeIconKind = { entity: EntityKind | 'workflow' } | { step: StepKind };

export function TypeIcon({ kind, size = 16, plain, className }: { kind: TypeIconKind; size?: number; plain?: boolean; className?: string }) {
  const meta = 'entity' in kind ? ENTITY[kind.entity] : STEP[kind.step];
  return (
    <span className={`fb-icon fb-ticon${className ? ` ${className}` : ''}`} style={{ fontSize: size * 0.9, width: size, height: size, color: plain ? undefined : meta.hue }} aria-hidden>
      {meta.glyph}
    </span>
  );
}
