/** F1 references, C16/F2 uniqueness, F3 emitted path clashes, F4 built-in names. */
import type { Step } from '@flowbench/schema';
import { portRefs } from '../text/params.js';
import { BUILTIN_AGENTS, BUILTIN_COMMANDS } from './rules.js';
import { cap, connAt, list, pickOr, stepAt, type Ctx } from './context.js';
import { must } from '../fault.js';
import { shownName } from '../graph/index.js';

export function checkReferences(ctx: Ctx): void {
  const { file } = ctx;
  if (!ctx.fg.workflows.has(file.root)) {
    ctx.report('F1', { pointer: '/root' }, `The main workflow "${file.root}" is not in the file. Set root to one of: ${list([...ctx.fg.workflows.keys()])}.`);
  }

  // Library-level references.
  file.library.agents.forEach((ag, i) => {
    const at = (tail: string) => ({ entity: { kind: 'agent' as const, name: ag.name }, pointer: `/library/agents/${i}${tail}` });
    (ag.skills ?? []).forEach((s, j) => {
      if (!ctx.skills.has(s)) ctx.report('F1', at(`/skills/${j}`), `Agent "${ag.name}" uses skill "${s}", which is not in the Library. ${pickOr(ctx.skills.keys(), 'add the skill to the Library')}`);
    });
    (ag.rules ?? []).forEach((r, j) => {
      if (!ctx.rules.has(r)) ctx.report('F1', at(`/rules/${j}`), `Agent "${ag.name}" follows rule "${r}", which is not in the Library. ${pickOr(ctx.rules.keys(), 'add the rule to the Library')}`);
    });
    (ag.plugins ?? []).forEach((p, j) => {
      if (!ctx.plugins.has(p)) ctx.report('F1', at(`/plugins/${j}`), `Agent "${ag.name}" uses plugin "${p}", which is not in the Library. ${pickOr(ctx.plugins.keys(), 'add the plugin to the Library')}`);
    });
    (ag.hooks ?? []).forEach((h, j) => {
      if (!ctx.scripts.has(h.script)) ctx.report('F1', at(`/hooks/${j}/script`), `A hook of agent "${ag.name}" runs script "${h.script}", which is not in the Library. ${pickOr(ctx.scripts.keys(), 'add the script to the Library')}`);
    });
  });
  file.library.rules.forEach((r, i) => {
    const at = (tail: string) => ({ entity: { kind: 'rule' as const, name: r.name }, pointer: `/library/rules/${i}${tail}` });
    if (r.check && !ctx.scripts.has(r.check)) ctx.report('F1', at('/check'), `Rule "${r.name}" is checked by script "${r.check}", which is not in the Library. ${pickOr(ctx.scripts.keys(), 'add the script to the Library')}`);
    if (Array.isArray(r.appliesTo)) {
      r.appliesTo.forEach((n, j) => {
        if (!ctx.agents.has(n)) ctx.report('F1', at(`/appliesTo/${j}`), `Rule "${r.name}" applies to agent "${n}", which is not in the Library. ${pickOr(ctx.agents.keys(), 'remove it')}`);
      });
    }
  });
  file.library.artifacts.forEach((art, i) => {
    if (art.validator && !ctx.scripts.has(art.validator)) {
      ctx.report('F1', { entity: { kind: 'artifact', name: art.name }, pointer: `/library/artifacts/${i}/validator` }, `Artifact "${art.name}" is validated by script "${art.validator}", which is not in the Library. ${pickOr(ctx.scripts.keys(), 'add the script to the Library')}`);
    }
  });

  // Workflow-level references.
  for (const { wf, wi, g } of ctx.workflows()) {
    for (const step of g.steps) {
      const at = (tail = '') => stepAt(wf, wi, step, tail);
      const name = `"${step.name}"`;
      const portList = (kind: 'inputs' | 'outputs') => step[kind] ?? [];
      for (const kind of ['inputs', 'outputs'] as const) {
        portList(kind).forEach((p, j) => {
          if (p.artifact !== undefined && !ctx.artifacts.has(p.artifact)) {
            ctx.report('F1', { ...at(`/${kind}/${j}/artifact`), port: p.name }, `Port "${p.name}" of ${name} carries artifact "${p.artifact}", which is not in the Library. ${pickOr(ctx.artifacts.keys(), 'add the artifact type to the Library')}`, { action: 'pick-artifact' });
          }
        });
      }
      (step.reads ?? []).forEach((r, j) => {
        if (!ctx.artifacts.has(r)) ctx.report('F1', at(`/reads/${j}`), `${name} reads artifact "${r}", which is not in the Library. ${pickOr(ctx.artifacts.keys(), 'add the artifact type to the Library')}`, { action: 'pick-artifact' });
      });
      checkStepRefs(ctx, step, name, at, g.byId);
    }

    wf.connections.forEach((c, ci) => {
      for (const end of ['from', 'to'] as const) {
        const ref = c[end];
        const step = g.byId.get(ref.step);
        const verb = end === 'from' ? 'starts at' : 'ends at';
        if (!step) {
          ctx.report('F1', connAt(wf, wi, ci, `/${end}/step`), `Connection ${c.id} ${verb} step "${ref.step}", which is not in "${wf.name}". Reconnect it to one of: ${list(g.steps.map((s) => s.id))}.`);
          continue;
        }
        if (ref.port === undefined || c.kind === 'after') continue;
        const ports = must(ctx.portsOf(wf, step.id), 'ctx.portsOf(wf, step.id)');
        const side = end === 'from' ? ports.outputs : ports.inputs;
        if (!side.some((p) => p.name === ref.port)) {
          const what = end === 'from' ? 'output' : 'input';
          const names = side.map((p) => p.name);
          ctx.report('F1', { ...connAt(wf, wi, ci, `/${end}/port`), port: ref.port }, `Connection ${c.id} ${verb} port "${ref.port}" of "${step.name}", which has no such ${what}.${names.length ? ` Pick one of: ${list(names)}.` : ''}`, { action: 'remove' });
        }
      }
      if (c.kind === 'loop' && c.onExhausted !== undefined && !g.byId.has(c.onExhausted)) {
        ctx.report('F1', connAt(wf, wi, ci, '/onExhausted'), `The loop ${c.id} goes to "${c.onExhausted}" when its tries run out, but "${wf.name}" has no such step. Pick a step of this workflow, or leave it empty to halt.`);
      }
    });
  }
}

function checkStepRefs(ctx: Ctx, step: Step, name: string, at: (tail?: string) => ReturnType<typeof stepAt>, byId: Map<string, Step>): void {
  switch (step.kind) {
    case 'agent': {
      const s = step;
      if (!ctx.agents.has(s.agent)) ctx.report('F1', at('/agent'), `Step ${name} uses agent "${s.agent}", which is not in the Library. ${pickOr(ctx.agents.keys(), 'add the agent to the Library')}`, { action: 'pick-agent' });
      (s.skills ?? []).forEach((k, j) => {
        if (!ctx.skills.has(k)) ctx.report('F1', at(`/skills/${j}`), `Step ${name} uses skill "${k}", which is not in the Library. ${pickOr(ctx.skills.keys(), 'add the skill to the Library')}`);
      });
      (s.rules ?? []).forEach((r, j) => {
        if (!ctx.rules.has(r)) ctx.report('F1', at(`/rules/${j}`), `Step ${name} follows rule "${r}", which is not in the Library. ${pickOr(ctx.rules.keys(), 'add the rule to the Library')}`);
      });
      const judges = [...byId.values()].filter((x) => x.kind === 'check' || x.kind === 'gate').map((x) => x.id);
      (s.doneWhen ?? []).forEach((d, j) => {
        if (d.judgedBy !== undefined && !byId.has(d.judgedBy)) ctx.report('F1', at(`/doneWhen/${j}/judgedBy`), `${name} is judged by "${d.judgedBy}", which is not a step of this workflow yet. Add that check or gate (a judge may be named before it is added)${judges.length ? `, or pick one that comes after: ${list(judges)}` : ''}.`);
      });
      (s.peers ?? []).forEach((p, j) => {
        if (!byId.has(p)) ctx.report('F1', at(`/peers/${j}`), `${name} lists peer "${p}", which is not a step of this workflow. Pick another agent step or remove it.`);
      });
      break;
    }
    case 'script':
    case 'check': {
      if (!ctx.scripts.has(step.script)) ctx.report('F1', at('/script'), `Step ${name} runs script "${step.script}", which is not in the Library. ${pickOr(ctx.scripts.keys(), 'add the script to the Library')}`);
      const ports = { in: step.kind === 'check' ? ['in'] : (step.inputs ?? []).map((p) => p.name), out: step.kind === 'check' ? ['pass', 'fail'] : (step.outputs ?? []).map((p) => p.name) };
      (step.args ?? []).forEach((arg, j) => {
        for (const ref of portRefs(arg)) {
          if (!ports[ref.dir].includes(ref.port)) {
            ctx.report('F1', at(`/args/${j}`), `Argument "{{${ref.dir}.${ref.port}}}" of ${name} names port "${ref.port}", which ${name} does not have as an ${ref.dir === 'in' ? 'input' : 'output'}. Use one of: ${list(ports[ref.dir].map((x) => `{{${ref.dir}.${x}}}`))}.`);
          }
        }
      });
      break;
    }
    case 'workflow':
      if (!ctx.fg.workflows.has(step.workflow)) ctx.report('F1', at('/workflow'), `Block ${name} uses workflow "${step.workflow}", which is not in the file. ${pickOr(ctx.fg.workflows.keys(), 'add the workflow')}`);
      break;
    case 'trigger':
    case 'gate':
    case 'end':
      // they name no Library entity or workflow
      break;
  }
}

export function checkUnique(ctx: Ctx): void {
  const { file } = ctx;
  const dups = <T>(xs: T[], key: (x: T) => string) => {
    const seen = new Set<string>();
    const out: Array<{ x: T; i: number }> = [];
    xs.forEach((x, i) => {
      const k = key(x);
      if (seen.has(k)) out.push({ x, i });
      seen.add(k);
    });
    return out;
  };
  for (const { x, i } of dups(file.workflows, (w) => w.id)) {
    ctx.report('C16', { workflow: x.id, pointer: `/workflows/${i}/id` }, `Two workflows have the id "${x.id}". Give one a new id.`);
  }
  file.workflows.forEach((wf, wi) => {
    for (const { x, i } of dups(wf.steps, (s) => s.id)) {
      ctx.report('C16', { workflow: wf.id, step: x.id, pointer: `/workflows/${wi}/steps/${i}/id` }, `Two steps in "${wf.name}" have the id "${x.id}". Give one a new id.`);
    }
    for (const { x, i } of dups(wf.connections, (c) => c.id)) {
      ctx.report('C16', { workflow: wf.id, connection: x.id, pointer: `/workflows/${wi}/connections/${i}/id` }, `Two connections in "${wf.name}" have the id "${x.id}". Give one a new id.`);
    }
    // F30 (warning): runs show blocks by name, so two blocks of one workflow should not share one.
    // Derived names are numbered apart (ADR-0052), so only a name the person typed can repeat.
    const byName = new Map<string, Step>();
    for (const s of wf.steps) {
      const key = shownName(s).toLowerCase();
      const first = byName.get(key);
      if (!first) byName.set(key, s);
      else if (first.id !== s.id) ctx.report('F30', stepAt(wf, wi, s, '/name'), `Two blocks in "${wf.name}" are named "${shownName(s)}". Runs show blocks by name: rename one, or clear its name so it shows the one it gets from what it runs.`);
    }
  });
  const kinds = [
    ['agents', 'agent', 'agents'],
    ['skills', 'skill', 'skills'],
    ['rules', 'rule', 'rules'],
    ['artifacts', 'artifact', 'artifact types'],
    ['scripts', 'script', 'scripts'],
    ['plugins', 'plugin', 'plugins'],
  ] as const;
  for (const [key, kind, plural] of kinds) {
    const xs = (file.library[key] ?? []) as Array<{ name: string }>;
    for (const { x, i } of dups(xs, (e) => e.name)) {
      ctx.report('F2', { entity: { kind, name: x.name }, pointer: `/library/${key}/${i}/name` }, `Two ${plural} in the Library have the name "${x.name}". Rename one.`);
    }
  }
  // MCP server names share one namespace (.mcp.json, mcp__<server>__ tools) across plugins.
  const servers = (file.library.plugins ?? []).flatMap((p, pi) => p.servers.map((sv, si) => ({ p, sv, pointer: `/library/plugins/${pi}/servers/${si}/name` })));
  for (const { x } of dups(servers, (e) => e.sv.name)) {
    ctx.report('F2', { entity: { kind: 'plugin', name: x.p.name }, pointer: x.pointer }, `Two plugin servers are called "${x.sv.name}"; their tools would mix. Rename the server in plugin "${x.p.name}".`);
  }
  for (const { x, i } of dups(file.params ?? [], (p) => p.name)) {
    ctx.report('F2', { entity: { kind: 'param', name: x.name }, pointer: `/params/${i}/name` }, `Two params have the name "${x.name}". Rename one.`);
  }
}

interface Emitted {
  path: string;
  label: string;
  name: string;
  type: 'agent' | 'skill';
  at: ReturnType<typeof stepAt> | { entity: { kind: 'agent' | 'skill'; name: string } };
}

/** Every agent and skill name the compiler will emit (namespace applied). */
export function emittedNames(ctx: Ctx): Emitted[] {
  const { ns, file } = ctx;
  const out: Emitted[] = [];
  const usedAgents = new Set<string>();
  const usedSkills = new Set<string>();
  let runner = false;
  for (const { g } of ctx.workflows()) {
    for (const s of g.steps) {
      if (s.kind === 'agent' && ctx.agents.has(s.agent)) {
        usedAgents.add(s.agent);
        for (const k of s.skills ?? []) if (ctx.skills.has(k)) usedSkills.add(k);
      }
      if (s.kind === 'workflow' && must(g.pred.get(s.id), 'g.pred.get(s.id)').some((c) => c.kind === 'dispatch')) runner = true;
    }

  }
  for (const a of usedAgents) for (const k of must(ctx.agents.get(a), 'ctx.agents.get(a)').skills ?? []) if (ctx.skills.has(k)) usedSkills.add(k);

  for (const k of file.library.skills.map((s) => s.name)) {
    if (usedSkills.delete(k)) out.push({ path: `.claude/skills/${ns}${k}/`, label: `skill "${k}"`, name: ns + k, type: 'skill', at: { entity: { kind: 'skill', name: k } } });
  }
  for (const a of file.library.agents.map((x) => x.name)) {
    if (usedAgents.delete(a)) out.push({ path: `.claude/agents/${ns}${a}.md`, label: `agent "${a}"`, name: ns + a, type: 'agent', at: { entity: { kind: 'agent', name: a } } });
  }
  if (runner) out.push({ path: `.claude/agents/${ns}workflow-runner.md`, label: 'the generated workflow runner', name: `${ns}workflow-runner`, type: 'agent', at: { entity: { kind: 'agent', name: 'workflow-runner' } } });
  // every started workflow's Triggers become commands
  for (const { wf, wi, g } of ctx.workflows()) {
    for (const s of g.steps) {
      if (s.kind !== 'trigger' || s.on === 'called') continue;
      const cmd = s.command ?? s.id;
      out.push({ path: `.claude/skills/${ns}${cmd}/`, label: `the command of Trigger "${s.name}"`, name: ns + cmd, type: 'skill', at: stepAt(wf, wi, s, '/command') });
    }
  }
  if (ctx.wayOfWorking) out.push({ path: `.claude/skills/${ns}way-of-working/`, label: 'the suggested way of working', name: `${ns}way-of-working`, type: 'skill', at: { pointer: '/root' } });
  for (const { wf, wi } of ctx.workflows()) {
    out.push({ path: `.claude/skills/${ns}${wf.id}-run/`, label: `the orchestrator of "${wf.name}"`, name: `${ns}${wf.id}-run`, type: 'skill', at: { workflow: wf.id, pointer: `/workflows/${wi}/id` } });
  }
  return out;
}

export function checkEmitted(ctx: Ctx): void {
  const emitted = emittedNames(ctx);
  const byPath = new Map<string, Emitted[]>();
  for (const e of emitted) byPath.set(e.path, [...(byPath.get(e.path) ?? []), e]);
  for (const [path, es] of byPath) {
    if (es.length < 2) continue;
    ctx.report('F3', must(es[0], 'es[0]').at, `${cap(must(es[0], 'es[0]').label)} and ${must(es[1], 'es[1]').label} both become ${path}. Rename one, or set a name prefix.`);
  }
  // F4 is Claude Code's own names; the exec targets have T7
  for (const e of ctx.targetIds.includes('claude') ? emitted : []) {
    const n = e.name.toLowerCase();
    if (e.type === 'agent' && BUILTIN_AGENTS.includes(n)) {
      ctx.report('F4', e.at, `${cap(e.label)} has the name of a built-in agent; set a name prefix or rename it.`);
    }
    if (e.type === 'skill' && BUILTIN_COMMANDS.includes(n)) {
      ctx.report('F4', e.at, `${cap(e.label)} has the name of a built-in command (/${n}); set a name prefix or rename it.`);
    }
  }
}


