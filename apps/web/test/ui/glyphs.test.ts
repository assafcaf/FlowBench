/** One glyph per meaning (expert review 2026-11-29: design-system F1, content F1): no glyph is
 *  used twice across ENTITY, STEP and ICON, and every type word is singular. */
import { describe, expect, it } from 'vitest';
import { ICON } from '../../src/ui/icons';
import { ENTITY, STEP } from '../../src/ui/types';

const all: Array<[string, string]> = [
  ...Object.entries(ENTITY).map(([k, m]) => [`ENTITY.${k}`, m.glyph] as [string, string]),
  ...Object.entries(STEP).map(([k, m]) => [`STEP.${k}`, m.glyph] as [string, string]),
  ...Object.entries(ICON).map(([k, g]) => [`ICON.${k}`, g] as [string, string]),
];

describe('glyphs', () => {
  it('no glyph means two things across ENTITY, STEP and ICON', () => {
    const seen = new Map<string, string>();
    const clashes: string[] = [];
    for (const [where, g] of all) {
      const before = seen.get(g);
      if (before) clashes.push(`${g}: ${before} and ${where}`);
      else seen.set(g, where);
    }
    expect(clashes).toEqual([]);
  });

  it('the shell does not borrow type glyphs (logo, Library, Assistant)', () => {
    const types = new Set([...Object.values(ENTITY), ...Object.values(STEP)].map((m) => m.glyph));
    for (const k of ['logo', 'library', 'assistant', 'project', 'compile', 'dress', 'download', 'settings'] as const) expect(types.has(ICON[k])).toBe(false);
    expect(ICON.logo).not.toBe('⧉');
    expect(ICON.library).not.toBe('◉');
    expect(ICON.assistant).not.toBe('✦');
  });

  it('every type word is singular, and Rule is one rule', () => {
    expect(ENTITY.rule.word).toBe('Rule');
    for (const m of [...Object.values(ENTITY), ...Object.values(STEP)]) expect(m.word).not.toBe(m.plural);
  });

  it('type hues are tokens, applied to glyphs only', () => {
    for (const m of [...Object.values(ENTITY), ...Object.values(STEP)]) expect(m.hue).toMatch(/^var\(--t-[a-z]+\)$/);
  });
});
