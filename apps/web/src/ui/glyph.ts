/**
 * Legacy glyph values (ENTITY/STEP `.glyph`, ICON.*) that draw as SVG (round 3, design-system F1).
 *
 * Older call sites still render `{ENTITY.agent.glyph}` or `{ICON.close}` as a JSX child. Each such
 * value is now an SVG element (14 px, currentColor, so the wrapper's hue applies) that also
 * stringifies to its old glyph, so a template string or a tooltip keeps its text and every call
 * site keeps compiling. The static type stays `string` for that reason only.
 * New code draws <Icon name> / <TypeIcon kind> and never reads these.
 */
import { createElement, type ReactElement } from 'react';
import type { Drawing } from './iconset';
import { Svg } from './svg';

/** The text a glyph value stands for ('◉', '×'), whether it is a mark or a plain string. */
export const glyphText = (g: unknown): string => (typeof g === 'string' ? g : g && typeof g === 'object' && 'glyphText' in g ? String((g as { glyphText: string }).glyphText) : String(g));

/** True for a value made by `glyphMark`. */
export const isGlyphMark = (g: unknown): g is ReactElement & { glyphText: string } => !!g && typeof g === 'object' && 'glyphText' in g;

/**
 * An SVG element that renders as an icon and stringifies to `text`. React reads an element's
 * fields (`$$typeof`, `type`, `props`, `key`) through the prototype, so the frozen element made
 * by createElement stays untouched.
 */
export function glyphMark(text: string, draw: Drawing, className = 'fb-icon'): string {
  const el = createElement(Svg, { draw, size: 14, className });
  const mark = Object.create(el) as object;
  const str = () => text;
  Object.defineProperties(mark, {
    glyphText: { value: text },
    toString: { value: str },
    valueOf: { value: str },
    toJSON: { value: str },
    [Symbol.toPrimitive]: { value: str },
  });
  return mark as unknown as string;
}
