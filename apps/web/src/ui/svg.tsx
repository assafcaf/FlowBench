/**
 * The one SVG renderer behind every icon (Icon, TypeIcon, legacy glyph marks). Three sizes only
 * (design-system F1, Apple SF Symbols scales): 14 inline with 12–13 px text, 16 in controls and
 * navigation, 20 in page heads. Any other size maps to the nearest of the three. One 1.5 px stroke.
 */
import type { CSSProperties } from 'react';
import type { Drawing } from './iconset';

export type IconSize = 14 | 16 | 20;
export const ICON_SIZES: readonly IconSize[] = [14, 16, 20];

/** The nearest allowed size: ≤14 → 14, 15–17 → 16, ≥18 → 20. */
export const iconSize = (n: number | undefined): IconSize => (n === undefined ? 16 : n <= 14 ? 14 : n <= 17 ? 16 : 20);

export function Svg({ draw, size, title, className, style }: { draw: Drawing; size?: number; title?: string; className: string; style?: CSSProperties }) {
  const s = iconSize(size);
  return (
    <svg
      className={className}
      style={style}
      width={s}
      height={s}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={(1.5 * 24) / s}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      {title ? <title>{title}</title> : null}
      {draw.map((sh, i) => {
        if (typeof sh === 'string') return <path key={i} d={sh} />;
        const fill = sh.fill ? { fill: 'currentColor', stroke: 'none' } : undefined;
        if ('c' in sh) return <circle key={i} cx={sh.c[0]} cy={sh.c[1]} r={sh.c[2]} {...fill} />;
        if ('r' in sh) return <rect key={i} x={sh.r[0]} y={sh.r[1]} width={sh.r[2]} height={sh.r[3]} rx={sh.r[4]} {...fill} />;
        return <path key={i} d={sh.d} {...fill} />;
      })}
    </svg>
  );
}
