/** One icon per meaning (expert review 2026-11-29: design-system F1, content F1): no drawing and
 *  no text fallback is used twice across entity types, block kinds and shell icons, and every
 *  type word is singular. */
import { describe, expect, it } from 'vitest';
import { ICON, type IconName } from '../../src/ui/icons';
import { SHELL_DRAW, STEP_DRAW, TYPE_DRAW, type Drawing } from '../../src/ui/iconset';
import { iconOfGlyph } from '../../src/ui/Icon';
import { ENTITY, STEP } from '../../src/ui/types';
import { glyphText, isGlyphMark } from '../../src/ui/glyph';
import { fileIcon } from '../../src/preview/compile';

const glyphs: Array<[string, string]> = [
  ...Object.entries(ENTITY).map(([k, m]) => [`ENTITY.${k}`, glyphText(m.glyph)] as [string, string]),
  ...Object.entries(STEP).map(([k, m]) => [`STEP.${k}`, glyphText(m.glyph)] as [string, string]),
  ...Object.entries(ICON).map(([k, g]) => [`ICON.${k}`, glyphText(g)] as [string, string]),
];
const drawings: Array<[string, Drawing]> = [
  ...Object.entries(TYPE_DRAW).map(([k, d]) => [`type.${k}`, d] as [string, Drawing]),
  ...Object.entries(STEP_DRAW).map(([k, d]) => [`step.${k}`, d] as [string, Drawing]),
  ...Object.entries(SHELL_DRAW).map(([k, d]) => [`icon.${k}`, d] as [string, Drawing]),
];

const clashes = <T,>(rows: Array<[string, T]>, key: (v: T) => string) => {
  const seen = new Map<string, string>();
  const out: string[] = [];
  for (const [where, v] of rows) {
    const k = key(v);
    const before = seen.get(k);
    if (before) out.push(`${before} and ${where}`);
    else seen.set(k, where);
  }
  return out;
};

describe('icons', () => {
  it('no two meanings share one drawing (entity types, block kinds, shell icons)', () => {
    expect(clashes(drawings, (d) => JSON.stringify(d))).toEqual([]);
  });

  it('every entity type, block kind and shell name has a drawing', () => {
    for (const k of Object.keys(ENTITY)) expect(TYPE_DRAW[k as keyof typeof TYPE_DRAW]?.length).toBeGreaterThan(0);
    for (const k of Object.keys(STEP)) expect(STEP_DRAW[k as keyof typeof STEP_DRAW]?.length).toBeGreaterThan(0);
    for (const k of Object.keys(ICON)) expect(SHELL_DRAW[k as IconName]?.length).toBeGreaterThan(0);
  });

  it('the shell does not borrow a type drawing (logo, Library, Assistant, Project, Compile, Dress)', () => {
    const types = new Set([...Object.values(TYPE_DRAW), ...Object.values(STEP_DRAW)].map((d) => JSON.stringify(d)));
    for (const k of ['logo', 'library', 'assistant', 'project', 'compile', 'dress', 'download', 'settings', 'file', 'folder'] as const) expect(types.has(JSON.stringify(SHELL_DRAW[k]))).toBe(false);
  });

  it('no text fallback means two things, and each maps back to its icon', () => {
    expect(clashes(glyphs, (g) => g)).toEqual([]);
    expect(iconOfGlyph(ENTITY.skill.glyph)).toEqual({ type: { entity: 'skill' } });
    expect(iconOfGlyph(STEP.gate.glyph)).toEqual({ type: { step: 'gate' } });
    expect(iconOfGlyph(ICON.assistant)).toEqual({ icon: 'assistant' });
  });

  it('legacy glyph values draw as SVG and still read as their text', () => {
    for (const g of [ENTITY.agent.glyph, STEP.gate.glyph, ICON.close]) expect(isGlyphMark(g)).toBe(true);
    expect(`${ICON.error} 2 errors`).toBe('✗ 2 errors');
    expect(String(ENTITY.skill.glyph)).toBe('✦');
    expect((ENTITY.agent.glyph as unknown as { type: unknown }).type).toBeTypeOf('function');
  });

  it('every type word is singular, and Rule is one rule', () => {
    expect(ENTITY.rule.word).toBe('Rule');
    for (const m of [...Object.values(ENTITY), ...Object.values(STEP)]) expect(m.word).not.toBe(m.plural);
  });

  it('type hues are tokens, applied to icons only', () => {
    for (const m of [...Object.values(ENTITY), ...Object.values(STEP)]) expect(m.hue).toMatch(/^var\(--t-[a-z]+\)$/);
  });

  it('a compiled file wears the icon of what it carries', () => {
    expect(fileIcon('.claude/agents/owner.md')).toEqual({ entity: 'agent' });
    expect(fileIcon('.claude/skills/ship/SKILL.md')).toEqual({ entity: 'skill' });
    expect(fileIcon('.flowbench/rules/tests-first.md')).toEqual({ entity: 'rule' });
    expect(fileIcon('.flowbench/artifacts/spec.md')).toEqual({ entity: 'artifact' });
    expect(fileIcon('.flowbench/jobs/build/implement.md')).toEqual({ step: 'agent' });
    expect(fileIcon('.flowbench/bin/fb.sh')).toEqual({ entity: 'script' });
    expect(fileIcon('harness.json')).toEqual({ entity: 'workflow' });
    expect(fileIcon('.claude/settings.json')).toEqual({ icon: 'fileConfig' });
    expect(fileIcon('.flowbench/VERSION')).toEqual({ icon: 'file' });
  });
});
