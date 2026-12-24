/** Content rules: C24, F12, C4, F9 (item patterns), F13, F14, F15, F16, F19, F31–F33 (required fields). */
import type { DiagnosticTarget, Slug, Step } from '@flowbench/schema';
import type { WorkflowGraph } from '../graph/index.js';
import { downstreamOf, hasWork, isStarted } from '../graph/index.js';
import { delegatedPaths } from '../text/delegate.js';
import { paramRefs } from '../text/params.js';
import { HOOK_EVENTS, KNOWN_TOOLS, MODEL_ALIASES, MODEL_ID_RE } from './rules.js';
import { connAt, stepAt, type Ctx } from './context.js';
import { must } from '../fault.js';

/** The variables an artifact path may name (`ArtifactType.path`): the compiler fills {step}, the engine the rest. */
export const PATH_VARS: readonly string[] = ['{run}', '{step}', '{item}', '{attempt}'];

export function checkContent(ctx: Ctx): void {
  const { file } = ctx;

  for (const { wf, wi, g } of ctx.workflows()) {
    for (const s of g.steps) {
      // C24
      if (s.kind === 'script') {
        for (const key of Object.keys(s.writes ?? {})) {
          if (!(s.outputs ?? []).some((p) => p.name === key)) {
            ctx.report('C24', stepAt(wf, wi, s, `/writes/${key}`), `"${s.name}" writes "${key}", which is not one of its outputs.`);
          }
        }
      }
      // F12
      if (s.kind === 'agent') {
        const after = downstreamOf(g, s.id);
        (s.doneWhen ?? []).forEach((d, j) => {
          if (d.judgedBy === undefined) return;
          const judge = g.byId.get(d.judgedBy);
          if (!judge) return; // F1
          const at = stepAt(wf, wi, s, `/doneWhen/${j}/judgedBy`);
          if (judge.kind !== 'check' && judge.kind !== 'gate') {
            ctx.report('F12', at, `"${s.name}" is judged by "${judge.name}", which is not a check or gate. Pick a check or gate that comes after.`);
          } else if (!after.has(judge.id)) {
            // Half built: the judge is not wired after the step yet. Only say "before" when it is.
            const before = forwardOf(g, judge.id).has(s.id);
            ctx.report(
              'F12',
              at,
              before
                ? `"${s.name}" is judged by "${judge.name}", which runs before it. Pick a check or gate that comes after.`
                : `"${s.name}" is judged by "${judge.name}", which is not connected after it yet. Connect "${s.name}" (or a step after it) to "${judge.name}".`,
            );
          }
        });
      }
      // F16 (warning)
      if (s.kind === 'trigger' && (s.on === 'schedule' || s.on === 'event')) {
        const how = s.on === 'schedule' ? 'on a schedule' : 'on an event';
        ctx.report('F16', stepAt(wf, wi, s, '/on'), `Trigger "${s.name}" runs ${how}; this version makes it started by people instead, as the slash command /${ctx.ns}${s.command ?? s.id}.`);
      }
    }
  }

  checkParams(ctx);
  checkAgentText(ctx);
  checkRequired(ctx);

  // F9: an item pattern (artifact `items`) must be a regular expression a dispatch can split by.
  file.library.artifacts.forEach((art, i) => {
    if (art.items === undefined) return;
    try {
      new RegExp(art.items, 'm');
    } catch {
      ctx.report('F9', { entity: { kind: 'artifact', name: art.name }, pointer: `/library/artifacts/${i}/items` }, `Artifact "${art.name}" has item pattern "${art.items}", which is not a regular expression. Use one such as ^- T[0-9]+:.`);
    }
  });

  // F13: artifact paths.
  file.library.artifacts.forEach((art, i) => {
    const p = art.path;
    if (p === undefined) return;
    const at: DiagnosticTarget = { entity: { kind: 'artifact', name: art.name }, pointer: `/library/artifacts/${i}/path` };
    const example = `.work/runs/{run}/${art.name}.${art.format === 'json' ? 'json' : 'md'}`;
    const segs = p.split(/[\\/]/);
    if (/^([A-Za-z]:)?[\\/]/.test(p) || p.startsWith('~')) {
      ctx.report('F13', at, `Artifact "${art.name}" has path "${p}". Use a repo-relative path such as ${example}.`);
    } else if (segs.includes('..')) {
      ctx.report('F13', at, `Artifact "${art.name}" has path "${p}", which leaves the repository. Remove "..", e.g. ${example}.`);
    } else if (segs[0] === '.claude' || (segs[0] === '.' && segs[1] === '.claude')) {
      ctx.report('F13', at, `Artifact "${art.name}" has path "${p}"; .claude/ belongs to the harness. Use a path such as ${example}.`);
    } else if (/^(\.\/)?\.work\/runs\//.test(p) && !p.includes('{run}')) {
      ctx.report('F13', at, `Artifact "${art.name}" lives under .work/runs/ but its path "${p}" has no {run}, so runs would overwrite each other. Add {run}.`);
    } else {
      const unknown = [...new Set([...p.matchAll(/\{[^{}]*\}/g)].map((m) => m[0]).filter((v) => !PATH_VARS.includes(v)))];
      if (unknown.length) {
        const copy = unknown.includes('{copy}') ? ' Each copy of a nested workflow keeps its files apart by itself, so its paths need no {copy}.' : '';
        ctx.report('F13', at, `Artifact "${art.name}" has path "${p}", which names ${unknown.join(' and ')}. A path may name only ${PATH_VARS.join(', ')}.${copy}`);
      }
    }
  });

  // F19 (warning): a wrapper around a file the harness does not carry.
  file.library.scripts.forEach((sc, i) => {
    const paths = delegatedPaths(sc.body);
    if (paths) {
      const msg = paths.length === 1
        ? `Script "${sc.name}" only runs ${paths[0]}, a file the harness does not carry, so it fails in every repository that lacks it. Put that file's content in the script body (in the Library: Edit, then Import a file).`
        : `Script "${sc.name}" only runs ${paths.join(' and ')}, files the harness does not carry, so it fails in every repository that lacks them. Put their content in the script body (in the Library: Edit, then Import a file).`;
      ctx.report('F19', { entity: { kind: 'script', name: sc.name }, pointer: `/library/scripts/${i}/body` }, msg);
    }
  });

  // F14, F15
  const known = (t: string) => t.startsWith('mcp__') || KNOWN_TOOLS.includes(t.replace(/\(.*$/s, '').trim());
  file.library.agents.forEach((ag, i) => {
    const at = (tail: string): DiagnosticTarget => ({ entity: { kind: 'agent', name: ag.name }, pointer: `/library/agents/${i}${tail}` });
    // the model Claude Code gets (F14 is Claude's rule; other targets map models, T2)
    const own = ag.models?.['claude'];
    const model = own ?? ag.model;
    if (ctx.targetIds.includes('claude') && model !== undefined && !MODEL_ALIASES.includes(model) && !MODEL_ID_RE.test(model)) {
      ctx.report('F14', at(own !== undefined ? '/models/claude' : '/model'), `Agent "${ag.name}" uses model "${model}"${own !== undefined ? ' on Claude Code' : ''}. Pick sonnet, opus, haiku, inherit or a claude- model id.`);
    }
    for (const key of ['tools', 'disallowedTools'] as const) {
      (ag[key] ?? []).forEach((t, j) => {
        if (!known(t)) ctx.report('F15', at(`/${key}/${j}`), `Agent "${ag.name}" lists tool "${t}", which Claude Code does not have.`);
      });
    }
    (ag.hooks ?? []).forEach((h, j) => {
      if (!HOOK_EVENTS.includes(h.event)) ctx.report('F15', at(`/hooks/${j}/event`), `A hook of agent "${ag.name}" listens to "${h.event}", which is not a Claude Code hook event.`);
    });
  });
  file.library.skills.forEach((sk, i) => {
    (sk.allowedTools ?? []).forEach((t, j) => {
      if (!known(t)) ctx.report('F15', { entity: { kind: 'skill', name: sk.name }, pointer: `/library/skills/${i}/allowedTools/${j}` }, `Skill "${sk.name}" allows tool "${t}", which Claude Code does not have.`);
    });
  });
}

/** Steps after `id` over forward connections (loops left out: a loop goes back). */
function forwardOf(g: WorkflowGraph, id: Slug): Set<Slug> {
  const seen = new Set<Slug>();
  const queue = (g.succ.get(id) ?? []).filter((c) => c.kind !== 'loop').map((c) => c.to.step);
  while (queue.length) {
    const v = must(queue.shift(), 'queue.shift()');
    if (seen.has(v)) continue;
    seen.add(v);
    for (const c of g.succ.get(v) ?? []) if (c.kind !== 'loop') queue.push(c.to.step);
  }
  return seen;
}

/** C4: params. */
function checkParams(ctx: Ctx): void {
  const { file } = ctx;
  (file.params ?? []).forEach((p, i) => {
    if (p.scope === 'compile' && p.value === undefined) {
      ctx.report('C4', { entity: { kind: 'param', name: p.name }, pointer: `/params/${i}/value` }, `Param "${p.name}" is set at compile time but has no value. Give it a value, or make its scope "target" so each repository sets it.`);
    }
  });

  const scan = (text: string | undefined, label: string, at: DiagnosticTarget) => {
    if (!text) return;
    for (const name of paramRefs(text)) {
      if (!ctx.params.has(name)) ctx.report('C4', { ...at, entity: at.entity ?? { kind: 'param', name } }, `${label} uses {{${name}}}, which is not a param. Add it under Params: scope "compile" with a value (baked into the harness), or scope "target" (set per repository; the engine gives an agent its value, and a script reads it with fb.sh config ${name}).`);
    }
  };
  const lib = file.library;
  lib.agents.forEach((x, i) => {
    const at = { entity: { kind: 'agent' as const, name: x.name } };
    scan(x.description, `The description of agent "${x.name}"`, { ...at, pointer: `/library/agents/${i}/description` });
    scan(x.system, `The system prompt of agent "${x.name}"`, { ...at, pointer: `/library/agents/${i}/system` });
  });
  lib.skills.forEach((x, i) => {
    const at = { entity: { kind: 'skill' as const, name: x.name } };
    scan(x.description, `The description of skill "${x.name}"`, { ...at, pointer: `/library/skills/${i}/description` });
    scan(x.instructions, `Skill "${x.name}"`, { ...at, pointer: `/library/skills/${i}/instructions` });
  });
  lib.rules.forEach((x, i) => { scan(x.text, `Rule "${x.name}"`, { entity: { kind: 'rule', name: x.name }, pointer: `/library/rules/${i}/text` }); });
  lib.artifacts.forEach((x, i) => { scan(x.template, `The template of artifact "${x.name}"`, { entity: { kind: 'artifact', name: x.name }, pointer: `/library/artifacts/${i}/template` }); });
  lib.scripts.forEach((x, i) => {
    const at: DiagnosticTarget = { entity: { kind: 'script', name: x.name }, pointer: `/library/scripts/${i}/body` };
    scan(x.body, `Script "${x.name}"`, at);
    for (const name of paramRefs(x.body)) {
      if (ctx.params.get(name)?.scope === 'target') {
        ctx.report('C4', at, `Script "${x.name}" uses {{${name}}}, which is set per repository. Either read it in the script with \`bash .flowbench/bin/fb.sh config ${name}\`, or make the param scope "compile" with a value so it is baked in.`);
      }
    }
  });

  for (const { wf, wi, g } of ctx.workflows()) {
    for (const s of g.steps) {
      const at = (tail: string) => stepAt(wf, wi, s, tail);
      scan(s.description, `The description of "${s.name}"`, at('/description'));
      if (s.kind === 'agent') {
        scan(s.task, `Task of "${s.name}"`, at('/task'));
        (s.doneWhen ?? []).forEach((d, j) => { scan(d.text, `A done-when of "${s.name}"`, at(`/doneWhen/${j}/text`)); });
      }
      if (s.kind === 'script' || s.kind === 'check') (s.args ?? []).forEach((x, j) => { scan(x, `An argument of "${s.name}"`, at(`/args/${j}`)); });
      if (s.kind === 'gate') scan(s.question, `The question of "${s.name}"`, at('/question'));
      if (s.kind === 'end') scan(s.deliver, `What "${s.name}" delivers`, at('/deliver'));
    }
  }
}

/** The platform's own plumbing, by name: its run kit and the words its old protocol printed. */
const PLUMBING = /(^|[^A-Za-z0-9_.-])(?:\.flowbench\/bin\/|fb\.sh\b|SCRIPT OK\b)/;

/**
 * F26: text an agent reads (its system text, its rules and skills, a step's task and done-when)
 * names none of the platform's plumbing (ADR-0042). The engine runs a rule's check after the
 * turn, fills repository settings in and gives run files by their paths; an agent told to do
 * that itself goes looking for a tool, or stops. Plumbing in a user's text is an error, never
 * the user's intent.
 */
const startedWithWork = (g: { steps: readonly Step[] }): boolean => isStarted(g) && hasWork(g);

/**
 * Required fields (QA (p)): a workflow does some work, and an agent step says what. An empty
 * stub compiles to a run that does nothing, so it is an error (not runnable). An agent with no
 * role prompt still runs, from its task alone, so that is a warning.
 *
 * Runnability is per entry (QA P13-1, ADR-0048 amendment): a run starts at one started workflow.
 * An empty started workflow that no block runs blocks only itself while another started workflow
 * has steps (F34, a warning; it is left out of the plan's entries). With no started workflow that
 * has steps, or when a block runs it, an empty workflow is F31: the version is not runnable.
 */
function checkRequired(ctx: Ctx): void {
  const others = [...ctx.workflows()].some(({ g }) => startedWithWork(g));
  for (const { wf, wi, g } of ctx.workflows()) {
    if (!hasWork(g) && others && isStarted(g) && !ctx.usedAsBlock(wf.id)) {
      // F34
      ctx.report('F34', { workflow: wf.id, pointer: `/workflows/${wi}/steps` }, `"${wf.name}" has no step between its Trigger and its End, so it cannot be started; runs start at the other started workflows. Add a block on its wire to run it.`);
    } else if (!hasWork(g)) {
      // F31
      ctx.report('F31', { workflow: wf.id, pointer: `/workflows/${wi}/steps` }, `"${wf.name}" has no step between its Trigger and its End, so a run of it would do nothing. Add a block on the wire.`);
    }
    for (const s of g.steps) {
      // F32
      if (s.kind === 'agent' && !s.task.trim()) ctx.report('F32', stepAt(wf, wi, s, '/task'), `"${s.name}" has no task, so its agent is not told what to do. Write the task: what this step does.`);
    }
  }
  // F33 (warning): once per agent some block runs, at its definition.
  const used = new Set(ctx.file.workflows.flatMap((w) => w.steps.flatMap((s) => (s.kind === 'agent' ? [s.agent] : []))));
  ctx.file.library.agents.forEach((a, i) => {
    if (used.has(a.name) && !a.system.trim()) {
      ctx.report('F33', { entity: { kind: 'agent', name: a.name }, pointer: `/library/agents/${String(i)}/system` }, `Agent "${a.name}" has no role prompt, so the blocks that run it work from their task alone. Write its role prompt in the Library.`);
    }
  });
  checkTokenLimits(ctx);
}

/** ADR-0069: what one try of a step may spend, and a loop's budget, are each 1,000 to 100,000,000 tokens. */
export const TOKEN_LIMIT = { min: 1_000, max: 100_000_000 } as const;
const tokenWords = (n: number) => n.toLocaleString('en-US');
const outOfRange = (n: number | undefined): n is number => n !== undefined && (!Number.isInteger(n) || n < TOKEN_LIMIT.min || n > TOKEN_LIMIT.max);

/** F37: a token limit outside its range. */
function checkTokenLimits(ctx: Ctx): void {
  const range = `between ${tokenWords(TOKEN_LIMIT.min)} and ${tokenWords(TOKEN_LIMIT.max)} tokens`;
  ctx.file.library.agents.forEach((a, i) => {
    if (outOfRange(a.limits?.maxTokens))
      ctx.report('F37', { entity: { kind: 'agent', name: a.name }, pointer: `/library/agents/${String(i)}/limits/maxTokens` }, `Agent "${a.name}" may spend ${tokenWords(a.limits.maxTokens)} tokens a try. Set a limit ${range}, or none.`);
  });
  for (const { wf, wi, g } of ctx.workflows()) {
    for (const s of g.steps) {
      if (s.kind === 'agent' && outOfRange(s.limits?.maxTokens))
        ctx.report('F37', stepAt(wf, wi, s, '/limits/maxTokens'), `"${s.name}" may spend ${tokenWords(s.limits.maxTokens)} tokens a try. Set a limit ${range}, or none.`);
    }
    wf.connections.forEach((c, ci) => {
      if (c.kind === 'loop' && outOfRange(c.maxTokens))
        ctx.report('F37', connAt(wf, wi, ci, '/maxTokens'), `The loop ${c.id} may spend ${tokenWords(c.maxTokens)} tokens. Set a budget ${range}, or none.`);
    });
  }
}

function checkAgentText(ctx: Ctx): void {
  const lib = ctx.file.library;
  const fix = 'Say what the agent must do or never do, and leave how it is proven to the platform: put a check script in the rule\'s check field (the engine runs it after the turn), name a repository setting as {{name}}, and a run file by its path.';
  const hit = (text: string | undefined) => !!text && PLUMBING.test(text);
  const say = (where: string) => `${where} names the platform's own run kit (fb.sh), which is not the workflow's to call. ${fix}`;
  lib.agents.forEach((x, i) => {
    if (hit(x.system)) ctx.report('F26', { entity: { kind: 'agent', name: x.name }, pointer: `/library/agents/${i}/system` }, say(`The system prompt of agent "${x.name}"`));
  });
  lib.skills.forEach((x, i) => {
    if (hit(x.instructions)) ctx.report('F26', { entity: { kind: 'skill', name: x.name }, pointer: `/library/skills/${i}/instructions` }, say(`Skill "${x.name}"`));
  });
  lib.rules.forEach((x, i) => {
    if (hit(x.text)) ctx.report('F26', { entity: { kind: 'rule', name: x.name }, pointer: `/library/rules/${i}/text` }, say(`Rule "${x.name}"`));
  });
  for (const { wf, wi, g } of ctx.workflows()) {
    for (const s of g.steps) {
      if (s.kind !== 'agent') continue;
      if (hit(s.task)) ctx.report('F26', stepAt(wf, wi, s, '/task'), say(`The task of "${s.name}"`));
      (s.doneWhen ?? []).forEach((d, j) => {
        if (hit(d.text)) ctx.report('F26', stepAt(wf, wi, s, `/doneWhen/${j}/text`), say(`A done-when of "${s.name}"`));
      });
    }
  }
}
