/** The library skills, as written. */
import type { FileEntry, SkillDef } from '@flowbench/schema';
import { LineWriter, yamlField } from '../text/index.js';
import { oneLine } from '../text/prose.js';
import { paramLine } from './fbsh.js';
import { entryOf } from './files.js';
import { O, type Model } from './model.js';

/* ──────────────── library skill ──────────────── */

export function emitSkill(m: Model, k: SkillDef, root = 'payload/claude/skills'): FileEntry[] {
  const o = (f: string) => O.ent('skill', k.name, f);
  const c = O.compiler('frontmatter');
  const w = new LineWriter();
  w.add('---', c);
  w.add(yamlField('name', m.ns + k.name), o('name'));
  w.add(yamlField('description', oneLine(m.sub(k.description))), o('description'));
  if (k.invocation === 'auto') w.add(yamlField('user-invocable', false), o('invocation'));
  if (k.invocation === 'manual') w.add(yamlField('disable-model-invocation', true), o('invocation'));
  if (k.allowedTools?.length) w.add(yamlField('allowed-tools', k.allowedTools.join(', ')), o('allowedTools'));
  if (k.context === 'fork') w.add(yamlField('context', 'fork'), o('context'));
  w.add('---', c);
  w.add(m.prose(k.instructions).text.trim(), o('instructions'));
  for (const p of m.prose(k.instructions).params) {
    w.blank(O.ent('param', p.name));
    w.add(paramLine(p), O.ent('param', p.name));
  }
  const dir = `${root}/${m.ns}${k.name}`;
  const out = [entryOf(`${dir}/SKILL.md`, w)];
  for (const f of k.files ?? []) out.push(entryOf(`${dir}/${f.path}`, new LineWriter().add(f.content, o('files')), f.executable ?? false));
  return out;
}
