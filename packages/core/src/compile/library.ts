/** Library files: rules, artifact templates, scripts. */
import type { ArtifactType, FileEntry, RuleDef, ScriptDef } from '@flowbench/schema';
import { LineWriter, yamlField } from '../text/index.js';
import { entryOf } from './files.js';
import { O, type Model } from './model.js';
import { scriptFile, shebang } from './paths.js';
import { must } from '../fault.js';

export function emitRule(m: Model, r: RuleDef): FileEntry {
  const o = (f: string) => O.ent('rule', r.name, f);
  const w = new LineWriter();
  w.add('---', O.compiler('frontmatter'));
  w.add(yamlField('name', r.name), o('name'));
  w.add(yamlField('applies-to', r.appliesTo === '*' ? '*' : r.appliesTo.map((a) => m.agentName(a)).join(', ')), o('appliesTo'));
  const sc = r.check ? m.scripts.get(r.check) : undefined;
  if (sc) w.add(yamlField('check', scriptFile(sc)), o('check'));
  w.add('---', O.compiler('frontmatter'));
  w.add(m.defText(r.text).text.trim(), o('text'));
  return entryOf(`payload/flowbench/rules/${r.name}.md`, w);
}

export function emitArtifact(m: Model, a: ArtifactType): FileEntry {
  const w = new LineWriter().add(m.sub(must(a.template, 'a.template')), O.ent('artifact', a.name, 'template'));
  return entryOf(`payload/flowbench/artifacts/${a.name}.md`, w);
}

export function emitScript(m: Model, s: ScriptDef): FileEntry {
  const w = new LineWriter();
  const body = m.sub(s.body);
  if (!body.startsWith('#!')) w.add(shebang(s), O.ent('script', s.name, 'runtime'));
  w.add(body, O.ent('script', s.name, 'body'));
  return entryOf(`payload/${scriptFile(s).replace(/^\.flowbench\//, 'flowbench/')}`, w, true);
}
