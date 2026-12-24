/**
 * The suggested way of working (ADR-0068): one skill, `<namespace>way-of-working`, written in the
 * installable harness only and only when asked for (`CompileOptions.wayOfWorking`). It reads the
 * workflow the way the engine walks it, from what the manifest already holds (stages, steps,
 * connections, loops, gates), so it cannot drift from it. It is a suggestion: no protocol, no
 * report line, no rule, permission or tool, and nothing in any agent's prompt.
 */
import type { AgentDef, AgentStep, FileEntry, Manifest, ManifestWorkflow, Slug, Step } from '@flowbench/schema';
import { LineWriter, yamlField } from '../text/index.js';
import { decap, endDot, oneLine } from '../text/prose.js';
import { commandOf, rootTriggers, triggerWf } from './entry.js';
import { entryOf } from './files.js';
import { O, type Model } from './model.js';

export const WAY_OF_WORKING = 'way-of-working';

/** Finds a Library agent by name: a Model's `agents`, or any map of them. */
type Agents = { get(name: string): Pick<AgentDef, 'limits'> | undefined };

/** The turn limit an agent step works within: its own, else its agent's. */
export function turnLimitOf(agents: Agents, s: AgentStep): { turns: number; from: 'step' | 'agent' } | undefined {
  if (s.limits?.maxTurns !== undefined) return { turns: s.limits.maxTurns, from: 'step' };
  const a = agents.get(s.agent)?.limits?.maxTurns;
  return a === undefined ? undefined : { turns: a, from: 'agent' };
}

/** A loose step (ADR-0068 item 5): an agent step with a goal (done-when) and a bound (a turn
 *  limit), the order of the work left to its agent. Derived, never stored. */
export function looseStep(agents: Agents, s: Step): { turns: number; from: 'step' | 'agent' } | undefined {
  if (s.kind !== 'agent' || !s.doneWhen?.length) return undefined;
  return turnLimitOf(agents, s);
}

/** The skill's SKILL.md under each skills folder asked for (`payload/claude/skills`, `payload/agents/skills`). */
export function emitWayOfWorking(m: Model, manifest: Manifest, roots: readonly string[]): FileEntry[] {
  const w = writeWay(m, manifest);
  return roots.map((root) => entryOf(`${root}/${m.ns}${WAY_OF_WORKING}/SKILL.md`, w));
}

function writeWay(m: Model, manifest: Manifest): LineWriter {
  const h = m.file.harness;
  const c = O.compiler(WAY_OF_WORKING);
  const w = new LineWriter();
  w.add('---', c);
  w.add(yamlField('name', m.ns + WAY_OF_WORKING), c);
  w.add(yamlField('description', `A suggested way of working through ${h.name} ${h.version}: its steps in order, who does each, and where the work goes next.`), O.harness('name'));
  w.add(yamlField('disable-model-invocation', true), c);
  w.add('---', c);
  w.add(`# A suggested way of working: ${h.name} ${h.version}`, O.harness('name'));
  w.blank(c);
  w.add('This is a suggestion, written from the workflow this harness was compiled from. Follow it yourself, or ask an agent to. When FlowBench runs the workflow, its engine walks these same steps one at a time, each agent step in its own session.', c);
  const starts = rootTriggers(m);
  if (starts.length) {
    w.blank(c);
    w.add('## How it starts', c);
    w.blank(c);
    for (const t of starts) {
      const root = triggerWf(m, t);
      w.add(`- \`/${commandOf(m, t)}${t.argumentHint ? ' ' + t.argumentHint : ''}\` starts "${root.wf.name}".`, O.step(root.wf.id, t.id, 'command'));
    }
  }
  for (const mw of manifest.workflows) writeWorkflow(m, w, mw);
  return w;
}

function writeWorkflow(m: Model, w: LineWriter, mw: ManifestWorkflow): void {
  const info = m.info(mw.id);
  const c = O.compiler(WAY_OF_WORKING);
  const nameOf = (id: Slug) => info.g.byId.get(id)?.name ?? id;
  w.blank(c);
  w.add(`## ${mw.name}`, O.wf(mw.id, 'name'));
  w.blank(c);
  let n = 0;
  for (const stage of mw.stages) {
    for (const id of stage) {
      const s = info.g.byId.get(id);
      if (s === undefined || s.kind === 'trigger') continue;
      n += 1;
      const o = O.step(mw.id, id);
      w.add(`${n}. **${s.name}**: ${who(m, s)}.${task(m, s)}`, o);
      if (s.kind === 'agent') {
        for (const d of s.doneWhen ?? []) w.add(`   - Done when ${decap(endDot(oneLine(m.sub(d.text))))}${d.judgedBy ? ` ${nameOf(d.judgedBy)} judges it.` : ''}`, O.step(mw.id, id, 'doneWhen'));
        const loose = looseStep(m.agents, s);
        if (loose !== undefined) w.add(`   - It works toward that in its own order, within ${loose.turns} turns.`, O.step(mw.id, id, 'limits'));
      }
      for (const line of nextOf(mw, id, nameOf)) w.add(`   - ${line}`, O.step(mw.id, id, 'next'));
    }
  }
}

function who(m: Model, s: Step): string {
  switch (s.kind) {
    case 'agent':
      return `agent \`${m.agentName(s.agent)}\``;
    case 'script':
      return `script \`${s.script}\``;
    case 'check':
      return `check \`${s.script}\` (pass or fail)`;
    case 'gate':
      return 'a person decides';
    case 'workflow':
      return `the workflow "${m.info(s.workflow).wf.name}"`;
    case 'end':
      return 'the end';
    case 'trigger':
      return 'the start';
  }
}

function task(m: Model, s: Step): string {
  if (s.kind === 'agent') {
    const first = oneLine(m.prose(s.task).text.split('\n').find((l) => l.trim() !== '') ?? '');
    return first ? ` ${endDot(first.replace(/^#+\s*/, ''))}` : '';
  }
  if (s.kind === 'gate') return ` ${endDot(oneLine(m.prose(s.question).text))}`;
  return '';
}

/** Where the work goes from a step: its next steps, each decision, each loop with its tries. */
function nextOf(mw: ManifestWorkflow, id: Slug, nameOf: (id: Slug) => string): string[] {
  const gate = mw.gates.find((g) => g.step === id);
  const groups = new Map<string, string[]>();
  for (const c of mw.connections) {
    if (c.from.step !== id || c.kind === 'message') continue;
    const loop = mw.loops.find((l) => l.connection === c.id);
    const when = gate ? `On "${c.from.port}"` : c.on === 'PASS' ? 'On pass' : c.on === 'FAIL' ? 'On fail' : 'Next';
    const to = loop
      ? `back to ${nameOf(loop.to)}, at most ${loop.maxAttempts} ${loop.maxAttempts === 1 ? 'try' : 'tries'}`
      : `${nameOf(c.to.step)}${c.forEach !== undefined ? ' (one for each item)' : ''}`;
    const list = groups.get(when) ?? [];
    if (!list.includes(to)) list.push(to);
    groups.set(when, list);
  }
  return [...groups].map(([when, to]) => endDot(`${when}: ${to.join(', ')}`));
}
