/**
 * Skills: the entry skill per root Trigger and the library skills. The orchestrator skill of
 * each workflow is in orchestrator.ts.
 */
import type { FileEntry, SkillDef, TriggerStep } from '@flowbench/schema';
import { LineWriter, yamlField } from '../text/index.js';
import { decap, endDot, oneLine } from '../text/prose.js';
import { nativeDispatcher, type Dispatcher } from './dispatch.js';
import { triggerWf, commandOf } from './entry.js';
import { FB, fbc, paramLine } from './fbsh.js';
import { entryOf } from './files.js';
import { O, type Model } from './model.js';
import { forOrchestrator } from './paths.js';

/* ──────────────── entry skill ──────────────── */

export function emitEntry(m: Model, t: TriggerStep, d: Dispatcher = nativeDispatcher, dir = 'payload/claude/skills'): FileEntry {
  const root = triggerWf(m, t);
  const wf = root.wf.id;
  const so = (f?: string) => O.step(wf, t.id, f);
  const c = O.compiler('entry');
  const name = commandOf(m, t);
  const w = new LineWriter();
  w.add('---', c);
  w.add(yamlField('name', name), so('command'));
  const desc = oneLine(m.sub(t.description ?? root.wf.description)) || `Runs ${root.wf.name}`;
  w.add(yamlField('description', `${endDot(desc)} Starts the FlowBench workflow "${root.wf.name}".`), t.description ? so('description') : O.wf(wf, 'description'));
  if (t.argumentHint) w.add(yamlField('argument-hint', t.argumentHint), so('argumentHint'));
  w.add(yamlField('disable-model-invocation', true), c);
  w.add('---', c);
  w.add(d.mode === 'native' ? `# /${name}` : `# ${name}`, so('name'));
  w.blank(c);
  w.add(`Starts a run of "${root.wf.name}": ${decap(endDot(oneLine(m.sub(root.wf.description))))}`, O.wf(wf, 'description'));
  if (t.on === 'schedule' || t.on === 'event') {
    w.blank(so('on'));
    w.add(`This Trigger is meant to run ${t.on === 'schedule' ? `on a schedule (${t.schedule ?? 'not set'})` : `on an event (${t.event ?? 'not set'})`}; this version has no scheduler, so a person starts it with /${name}.`, so('on'));
  }
  w.blank(c);
  w.add(`\`fb.sh\` below is short for \`${FB}\`; run it exactly as written.`, c);
  w.blank(c);
  w.add(`1. Check the harness: ${fbc(`preflight --workflow ${wf}`)}. If its last line is \`PREFLIGHT FAILED <n>\`, show the user its output and stop (harness files must be committed before a run). Show the user any \`WARN\` line and go on.`, c);
  w.add(`2. Start the run: ${fbc(`run-start ${name}`)}. Its last line is one of these (a line \`BRANCH <name>\` before it names the run's own branch, which it has checked out):`, c);
  w.add(`   - \`RUN <id>\`: a new run. Go to step 3.`, c);
  w.add(`   - \`RESUME <id>\`: an unfinished run of ${d.mode === 'native' ? '/' : ''}${name} exists. Ask the user whether to resume it or start a new one. To resume, skip step 3. For a new one, run ${fbc(`run-start ${name} --new`)} and use the id on its \`RUN <id>\` line.`, c);
  w.add(`   - neither (it printed a \`fb.sh: …\` message instead): show the user the message and stop. A new run starts on a new branch from the default branch and needs a clean working tree, so the message says what to commit or stash first.`, c);
  const outs = root.ports.get(t.id)?.outputs ?? [];
  if (outs.length) {
    w.add(`3. Write the input of the run, from what the user typed after ${d.mode === 'native' ? `/${name} ($ARGUMENTS)` : `the ${name} command`}. If that is the path of an existing file, use the file's content; if it is empty, ask the user for it first.`, so('outputs'));
    for (const p of outs) {
      const art = p.artifact ? m.artifacts.get(p.artifact) : undefined;
      const path = forOrchestrator(m.outPaths(wf, t.id, p.name)[0]!.path).replace('$RUN', '<id>');
      w.add(`   - ${p.name}${art ? ` (${decap(oneLine(m.sub(art.description)))})` : ''}: write it to \`${path}\`.`, so('outputs'));
    }
  } else {
    w.add(`3. This run takes no input; nothing to write.`, c);
  }
  w.add(`4. ${d.useSkill(root.skill, '`<id>`')}, and follow it until the run ends or halts. Never do a step's work yourself, and never switch branches during the run.`, O.wf(wf, 'id'));
  return entryOf(`${dir}/${name}/SKILL.md`, w);
}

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
