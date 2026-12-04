/**
 * What the app's engine sends an agent step, and nothing else (docs/engine.md, "No words of our
 * own"): the step's task as the workflow says it, the files it reads and writes, its done-when.
 * Never how it is run: no report lines, no fb.sh, no state keys, no instance names. The engine
 * tells how a turn ended from the protocol and the step's files (`outputs`), and runs the checks
 * that prove the outputs itself (`checks`).
 *
 * Paths keep the Model's templates (`{run}`, `{item}`, `{copy}`); `{param:<name>}` stands for a
 * value that differs per repository; `{line}` is the one item of a step run per item. The engine
 * fills all of them in (the run plan contract lists where each may stand). A repository value the
 * step's agent, rules or skills name is listed under `Repository settings:` the same way, so no
 * file the agent reads tells it to look one up (ADR-0040).
 */
import type { AgentStep, Param, Slug } from '@flowbench/schema';
import { decap, endDot, oneLine } from '../text/prose.js';
import type { Model, WfInfo } from './model.js';
import { must } from '../fault.js';

export interface PlanBrief {
  /** The step's first message (a template). */
  text: string;
  /** Files the step must write (path templates): it is done only when each was written during it. */
  outputs: string[];
  /** Scripts that prove the outputs (an artifact's validator, a rule's check), run by the engine after the turn. */
  checks: Array<{ name: string; script: string; args: string[] }>;
  /** Repository values the text names (`{param:<name>}`); `secret`: a secret value may reach the prompt here (the compiler sets none yet). */
  params: Array<{ name: string; optional?: boolean; secret?: boolean }>;
  /** Where the step writes a question for the person (decision E3); only a step that may ask has one. */
  question?: string;
}

const code = (x: string) => '`' + x + '`';

/** The brief of one agent step. */
export function briefOf(m: Model, info: WfInfo, s: AgentStep): PlanBrief {
  const wf = info.wf.id;
  const g = info.g;
  const ports = must(info.ports.get(s.id), 'info.ports.get(s.id)');
  const parts: string[] = [];
  const params = new Map<string, { name: string; optional?: boolean }>();
  /** The workflow's text, a repository value left as `{param:<name>}` for the engine to fill. */
  const prose = (t: string) =>
    m
      .sub(t)
      .replace(/\{\{\s*([A-Za-z][A-Za-z0-9_-]*)\s*\}\}/g, (whole, name: string, at: number, all: string) => {
        const p = m.targetParams.get(name);
        if (!p) return whole;
        params.set(name, { name, ...(p.optional ? { optional: true } : {}) });
        // already inside a code span: the value joins it as is
        const inCode = (all.slice(0, at).match(/`/g)?.length ?? 0) % 2 === 1;
        return inCode ? `{param:${name}}` : "`{param:" + name + "}`";
      })
      .trim();

  if (s.description) parts.push(oneLine(m.sub(s.description)));
  parts.push(prose(s.task));

  const what = (art: Slug | undefined) => {
    const a = art ? m.artifacts.get(art) : undefined;
    return a ? ` (${a.name}: ${decap(oneLine(m.sub(a.description)))})` : '';
  };

  /** A step run once per item reads its own item's files; any other reads every item's. */
  const perItem = g.wf.connections.some((x) => x.to.step === s.id && x.kind === 'dispatch' && !!x.forEach);
  const each = (path: string) => (!perItem && path.includes('{item}') ? `${code(path.replace(/\{item\}/g, '*'))} (one per item)` : code(path));
  const reads: string[] = [];
  for (const p of ports.inputs) {
    const conns = g.wf.connections.filter((x) => x.to.step === s.id && x.to.port === p.name);
    // a step run per item reads its one item, filled in by the engine where the brief names it
    if (conns.some((x) => x.kind === 'dispatch' && x.forEach)) {
      reads.push(`- ${p.name}${what(p.artifact)}, your one item: {line}`);
      continue;
    }
    const paths = [...new Set(m.inPaths(wf, s.id, p.name).map((r) => each(r.path)))];
    if (!paths.length) continue;
    reads.push(`- ${p.name}${what(p.artifact)}${!p.required ? ', if there' : ''}: ${paths.join(', ')}`);
  }
  for (const r of s.reads ?? []) reads.push(`- ${r}${what(r)}: ${code(m.readPath(wf, r))}`);
  if (reads.length) parts.push(['Reads:', ...reads].join('\n'));

  const outputs: string[] = [];
  const checks: PlanBrief['checks'] = [];
  const writes: string[] = [];
  const noteOnly = new Set(m.messagesFrom(wf, s.id).filter((x) => !must(g.succ.get(s.id), 'g.succ.get(s.id)').some((y) => y.kind !== 'message' && y.from.port === x.from.port)).map((x) => x.from.port));
  for (const p of ports.outputs) {
    const path = m.outPaths(wf, s.id, p.name)[0]?.path;
    if (!path) continue;
    const art = p.artifact ? m.artifacts.get(p.artifact) : undefined;
    const extra = [
      ...(art?.items ? [`one item per line matching ${code(art.items)}`] : []),
      ...(art?.template ? [`template ${code(`.flowbench/artifacts/${art.name}.md`)}`] : []),
      ...(noteOnly.has(p.name) ? ['only when there is something to say'] : []),
    ];
    writes.push(`- ${p.name}${what(p.artifact)}: ${code(path)}${extra.length ? `; ${extra.join('; ')}` : ''}`);
    if (!noteOnly.has(p.name)) outputs.push(path);
    const v = art?.validator ? m.scripts.get(art.validator) : undefined;
    if (v) checks.push({ name: v.name, script: v.name, args: [path] });
  }
  if (writes.length) parts.push(['Writes:', ...writes].join('\n'));

  // the one way this step asks the person: a file it writes (decision E3); the engine never reads its reply for a question
  const question = s.canAskHuman ? m.questionPath(wf, s.id) : undefined;
  if (question) parts.push(`Asking: when you need the person to decide something before you can finish, write your question to ${code(question)} and end your turn. Their answer comes back to you here.`);

  if (s.doneWhen?.length) parts.push(['Done when:', ...s.doneWhen.map((d) => `- ${endDot(oneLine(prose(d.text))).replace(/\.$/, '')}`)].join('\n'));

  const stepRules = (s.rules ?? []).map((r) => m.rules.get(r)).filter((r) => r !== undefined && !m.rulesForAgent(s.agent).includes(r));
  if (stepRules.length) parts.push(['Rules:', ...stepRules.map((r) => `- ${oneLine(prose(must(r, 'r').text))}`)].join('\n'));
  for (const r of m.rulesForStep(s)) if (r.check && m.scripts.has(r.check)) checks.push({ name: r.name, script: must(m.scripts.get(r.check), 'm.scripts.get(r.check)').name, args: [] });

  const skills = (s.skills ?? []).map((k) => m.skills.get(k)).filter((k) => k !== undefined);
  if (skills.length) parts.push(`Skills: ${skills.map((k) => code(`${m.ns}${k.name}`)).join(', ')}`);

  // The repository settings the step's definitions name (its agent's system text and rules, its
  // skills): those files name a setting as written, so its value for this run comes here, filled
  // in by the engine like the task's. Never a command to look one up (docs/engine.md).
  const settings = definitionParams(m, s).filter((p) => p.scope === 'target');
  if (settings.length) {
    parts.push(['Repository settings:', ...settings.map((p) => `- ${p.name}${p.optional ? ' (empty: not used in this repository)' : ''}: {param:${p.name}}`)].join('\n'));
    for (const p of settings) params.set(p.name, { name: p.name, ...(p.optional ? { optional: true } : {}) });
  }

  return { text: parts.filter(Boolean).join('\n\n'), outputs, checks, params: [...params.values()], ...(question ? { question } : {}) };
}

/** The params the files a step runs with name as `{{name}}`: its agent's system text, the rules
 *  on its agent, and the skills of its agent and of the step (in the order they first appear). */
function definitionParams(m: Model, s: AgentStep): Param[] {
  const a = m.agents.get(s.agent);
  const texts = [
    a?.system ?? '',
    ...m.rulesForAgent(s.agent).map((r) => r.text),
    ...[...new Set([...(a?.skills ?? []), ...(s.skills ?? [])])].map((k) => m.skills.get(k)?.instructions ?? ''),
  ];
  const out: Param[] = [];
  for (const t of texts) for (const p of m.prose(t).params) if (!out.includes(p)) out.push(p);
  return out;
}
