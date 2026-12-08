/** Target rules T1–T7 (docs/research/harness-targets.md §3.4), T9–T11. */
import { TARGET_IDS, type AgentDef } from '@flowbench/schema';
import { hooksOn } from '@flowbench/contracts';
import { CODEX_BUILTIN_SKILLS, EXEC_REPLACED_TOOLS, PI_BUILTIN_COMMANDS, PI_HOOK_EVENTS, PI_TOOLS, SESSION_RESUME } from '../compile/targets/caps.js';
import { DEFAULT_ORCHESTRATION, harnessOfAgent, toolServersOn, isTargetId, resolveTargets, targetConfigs, type ResolvedTarget } from '../compile/targets/config.js';
import { bashPrefix, modelFor } from '../compile/targets/exec.js';
import { stagesOf } from '../graph/index.js';
import { needsOf } from '../needs/index.js';
import { stepAt, type Ctx } from './context.js';
import { emittedNames } from './references.js';
import { must } from '../fault.js';

const NAME = { claude: 'Claude Code', codex: 'Codex', pi: 'Pi' } as const;

const KNOWN = TARGET_IDS.join(', ');

export function checkTargets(ctx: Ctx): void {
  const file = ctx.file;
  // the targets as listed: the ones an agent's harness adds are judged on that agent (below)
  const configs = targetConfigs(file, ctx.targetIds).slice(0, ctx.listedTargets);
  const seen = new Set<string>();
  configs.forEach((t, i) => {
    const at = { pointer: `/harness/targets/${i}` };
    if (!isTargetId(t.id)) {
      ctx.report('T1', at, `"${t.id}" is not a target this compiler knows. Use one of: ${KNOWN}.`);
      return;
    }
    if (seen.has(t.id)) ctx.report('T1', at, `The target "${t.id}" is listed twice. Keep one.`);
    seen.add(t.id);
    const want = t.orchestration ?? DEFAULT_ORCHESTRATION[t.id];
    if (want !== DEFAULT_ORCHESTRATION[t.id])
      ctx.report(
        'T6',
        { pointer: `/harness/targets/${i}/orchestration` },
        t.id === 'claude'
          ? 'Claude Code runs agent steps as its own subagents; exec orchestration for Claude is not in this version. Remove orchestration, or set it to "native".'
          : `${t.id === 'pi' ? 'Pi has no subagents' : 'Native Codex subagents are not in this version'}, so its agent steps run through fb.sh dispatch. Remove orchestration, or set it to "exec".`,
      );
  });
  file.library.agents.forEach((ag, i) => {
    if (ag.harness !== undefined && !isTargetId(ag.harness))
      ctx.report('T1', { entity: { kind: 'agent', name: ag.name }, pointer: `/library/agents/${i}/harness` }, `Agent "${ag.name}" runs on "${ag.harness}", which is not a target. Use one of: ${KNOWN}.`);
    for (const k of Object.keys(ag.models ?? {}))
      if (!isTargetId(k))
        ctx.report('T1', { entity: { kind: 'agent', name: ag.name }, pointer: `/library/agents/${i}/models/${k}` }, `Agent "${ag.name}" sets a model for "${k}", which is not a target. Use one of: ${KNOWN}.`);
  });
  for (const t of resolveTargets(file, ctx.targetIds)) if (t.orchestration === 'exec') checkExec(ctx, t);
  checkHarnessNeeds(ctx);
  checkHarnessHooks(ctx);
  checkHarnessResume(ctx);
}

/**
 * T9 (ADR-0047): an agent step is given tool servers (its needs', its agent's plugins') only on a
 * harness that takes them. What a harness takes is a capability, never its name: the machine's
 * readiness when checked against one, else the harness's declared default (`TOOL_SERVERS`).
 */
function checkHarnessNeeds(ctx: Ctx): void {
  for (const { wf, wi, g } of ctx.workflows())
    for (const s of g.steps) {
      if (s.kind !== 'agent') continue;
      const a = ctx.agents.get(s.agent);
      if (!a) continue; // F1 names it
      const h = harnessOfAgent(ctx.file, a, ctx.targetIds);
      if (toolServersOn(h, ctx.machineToolServers) !== 'none') continue;
      const on = isTargetId(h) ? NAME[h] : h;
      const needs = needsOf(s);
      if (needs.length) ctx.report('T9', stepAt(wf, wi, s, '/needs'), `"${s.name}" needs ${needs.map((n) => `a ${n.capability}`).join(' and ')}, but its agent "${a.name}" runs on ${on}, which takes no tool servers. Run "${a.name}" on a harness that does, or take the needs off the step.`);
      const plugins = a.plugins ?? [];
      if (plugins.length) ctx.report('T9', stepAt(wf, wi, s, '/agent'), `"${s.name}" runs agent "${a.name}", which uses ${plugins.map((x) => `"${x}"`).join(', ')}, on ${on}, which takes no tool servers: the step would run without them. Run "${a.name}" on a harness that does, or take the plugins off it.`);
    }
}

/**
 * T10 (QA P15-5): an agent's hooks keep rules (a deny, a check before a write), so an agent step
 * runs an agent with hooks only on a harness that runs them in an engine run: the machine's
 * readiness when checked against one, else what FlowBench proved of the harness (`hooksOn`,
 * tests/docker/harnesses.ts). Codex runs none headless, so the rule would silently not hold there.
 * Only hooks: a permission rule stays the harness's own (Codex's `.codex/rules`, T4).
 */
function checkHarnessHooks(ctx: Ctx): void {
  for (const { wf, wi, g } of ctx.workflows())
    for (const s of g.steps) {
      if (s.kind !== 'agent') continue;
      const a = ctx.agents.get(s.agent);
      if (!a || !(a.hooks ?? []).length) continue;
      const h = harnessOfAgent(ctx.file, a, ctx.targetIds);
      if ((ctx.machineHooks.get(h) ?? hooksOn(h)) !== 'none') continue;
      const on = isTargetId(h) ? NAME[h] : h;
      for (const k of a.hooks ?? [])
        ctx.report('T10', stepAt(wf, wi, s, '/agent'), `"${s.name}" runs agent "${a.name}" on ${on}, which does not run hooks in an engine run, so its ${k.event} hook "${k.script}" would never run and the rule it keeps would not hold. Move this rule to a permission, or run "${a.name}" on a harness that enforces hooks.`);
    }
}

/**
 * T11 (ADR-0063): a step that keeps its session between tries runs only on a harness whose agent
 * can continue a session (`SESSION_RESUME`, a declared default proven per pinned agent, assumption
 * K10). Elsewhere every kept try would halt: the engine never starts a new session in its place.
 */
export function checkHarnessResume(ctx: Ctx, resumes: Readonly<Record<string, boolean>> = SESSION_RESUME): void {
  for (const { wf, wi, g } of ctx.workflows())
    for (const s of g.steps) {
      if (s.kind !== 'agent' || s.session !== 'keep') continue;
      const a = ctx.agents.get(s.agent);
      if (!a) continue; // F1 names it
      const h = harnessOfAgent(ctx.file, a, ctx.targetIds);
      if (resumes[h] === true) continue;
      const on = isTargetId(h) ? NAME[h] : h;
      ctx.report('T11', stepAt(wf, wi, s, '/session'), `"${s.name}" keeps its session between tries, but its agent "${a.name}" runs on ${on}, which cannot continue a session, so every try after the first would stop. Start each try fresh, or run "${a.name}" on a harness that can continue one.`);
    }
}

/** What an exec target (Codex, Pi) cannot carry: T2–T5, T7 warnings, T6 errors. */
function checkExec(ctx: Ctx, t: ResolvedTarget): void {
  const file = ctx.file;
  const on = NAME[t.id];
  const used = new Set<string>();
  for (const { g } of ctx.workflows()) for (const s of g.steps) if (s.kind === 'agent') used.add(s.agent);
  file.library.agents.forEach((a, i) => {
    if (!used.has(a.name)) return;
    const at = (f: string) => ({ entity: { kind: 'agent' as const, name: a.name }, pointer: `/library/agents/${i}/${f}` });
    if (a.model && a.model !== 'inherit' && !modelFor(a, t))
      ctx.report('T2', at('model'), `Agent "${a.name}" has no model on ${on}: "${a.model}" is not in the ${t.id} target's model map, so ${on}'s default model runs it. Add "${a.model}" to that target's models, or set the agent's models.${t.id}.`);
    checkTools(ctx, t, a, at('tools'));
    checkPerms(ctx, t, a, at('permissions'));
    if (t.id === 'codex' && a.workspace === 'readonly')
      ctx.report('T4', at('workspace'), `Agent "${a.name}" is read-only, which Codex cannot enforce per agent: it runs in the workspace-write sandbox (it must still write its run files) and is only told not to edit. Accept it, or leave Codex out of the targets.`);
    if (a.memory && a.memory !== 'none') ctx.report('T5', at('memory'), `Agent "${a.name}" keeps a memory, which ${on} has no place for: it runs without one. Accept it, or set memory to "none".`);
    // Codex runs no hooks in an engine run at all (T10); on Pi, only the events its guard maps
    if (t.id === 'pi') (a.hooks ?? []).forEach((h, j) => {
      if (!PI_HOOK_EVENTS.includes(h.event))
        ctx.report('T5', { ...at(`hooks/${j}/event`) }, `The ${h.event} hook of agent "${a.name}" has no ${on} event, so it does not run there. Use one of: ${PI_HOOK_EVENTS.join(', ')}.`);
    });
  });
  for (const { wf, g } of ctx.workflows()) {
    for (const s of g.steps) {
      const at = { workflow: wf.id, step: s.id };
      if (s.kind === 'workflow' && must(g.pred.get(s.id), 'g.pred.get(s.id)').some((c) => c.kind === 'dispatch'))
        ctx.report('T6', at, `"${s.name}" is a workflow dispatched once per item, which exec mode cannot run yet (on ${on} the orchestrator would have to run each copy itself). Connect it with a handoff, or leave ${on} out of the targets.`);
      if (s.kind === 'agent' && (s.peers ?? []).length)
        ctx.report('T5', at, `"${s.name}" has peers, but on ${on} agent steps run one at a time and cannot talk while they work: they only leave notes in the run channel. Accept it, or remove the peers.`);
    }
    for (const c of wf.connections) {
      if (c.kind === 'message' && g.byId.get(c.from.step)?.kind === 'agent' && g.byId.get(c.to.step)?.kind === 'agent' && sameStage(ctx, wf.id, c.from.step, c.to.step))
        ctx.report('T5', { workflow: wf.id, connection: c.id }, `On ${on} agent steps run one at a time, so the message from "${must(g.byId.get(c.from.step), 'g.byId.get(c.from.step)').name}" reaches "${must(g.byId.get(c.to.step), 'g.byId.get(c.to.step)').name}" only through the run channel, not while both work. Accept it, or make it a handoff.`);
      if (c.kind === 'dispatch' && c.forEach) {
        const art = ctx.ports.get(wf.id)?.get(c.from.step)?.outputs.find((p) => p.name === c.forEach)?.artifact;
        const type = art ? ctx.artifacts.get(art) : undefined;
        if (type?.format === 'json' && !type.items)
          ctx.report('T5', { workflow: wf.id, connection: c.id }, `"${c.forEach}" is a JSON list, which fb.sh dispatch cannot split into items on ${on}: it reads list lines ("- x", "1. x") or the lines that match the artifact's item pattern. Write the list as Markdown, or give the artifact an item pattern.`);
      }
    }
  }
  const builtins = t.id === 'codex' ? CODEX_BUILTIN_SKILLS : PI_BUILTIN_COMMANDS;
  for (const e of emittedNames(ctx)) {
    if (e.type !== 'skill' || (t.id === 'pi' && !e.label.startsWith('the command'))) continue;
    if (builtins.includes(e.name.toLowerCase()))
      ctx.report('T7', e.at, `${must(e.label[0], 'e.label[0]').toUpperCase()}${e.label.slice(1)} has the name of a ${t.id === 'codex' ? 'skill Codex bundles' : 'built-in Pi command'} (${t.id === 'codex' ? '$' : '/'}${e.name}); set a name prefix or rename it.`);
  }
}

/** Both steps in one stage: a "live" message, sent while both run (Model.messageMode). */
function sameStage(ctx: Ctx, wf: string, a: string, b: string): boolean {
  const st = stagesOf(must(ctx.fg.graphs.get(wf), 'ctx.fg.graphs.get(wf)')).stageOf;
  return (st.get(a) ?? 0) === (st.get(b) ?? 0);
}

function checkTools(ctx: Ctx, t: ResolvedTarget, a: AgentDef, at: { entity: { kind: 'agent'; name: string }; pointer: string }): void {
  if (!a.tools) return;
  if (t.id === 'codex') {
    const missing = ['Edit', 'Write', 'Bash'].filter((x) => !must(a.tools, 'a.tools').includes(x));
    if (missing.length)
      ctx.report('T3', at, `Codex has no tool list per agent, so agent "${a.name}" can also use ${missing.join(', ')} there. Accept it, or leave Codex out of the targets.`);
    return;
  }
  const dropped = a.tools.filter((x) => !PI_TOOLS[x] && !EXEC_REPLACED_TOOLS.includes(x));
  if (dropped.length) ctx.report('T3', at, `Pi has no ${dropped.join(', ')} tool, so agent "${a.name}" runs without ${dropped.length > 1 ? 'them' : 'it'} there. Accept it, or remove ${dropped.length > 1 ? 'them' : 'it'} from the tools.`);
}

function checkPerms(ctx: Ctx, t: ResolvedTarget, a: AgentDef, at: { entity: { kind: 'agent'; name: string }; pointer: string }): void {
  const rules = [...(a.permissions?.allow ?? []), ...(a.permissions?.ask ?? []), ...(a.permissions?.deny ?? [])];
  const odd = rules.filter((r) => {
    const b = bashPrefix(r);
    if (b) return false;
    if (t.id === 'pi') return b === undefined || !/^(Read|Edit|Write)(\(.*\))?$/.test(r);
    return true;
  });
  if (odd.length)
    ctx.report(
      'T4',
      at,
      `${odd.map((r) => `"${r}"`).join(', ')} of agent "${a.name}" cannot be enforced on ${NAME[t.id]} (${t.id === 'codex' ? 'its command rules hold only command prefixes' : 'the guard extension checks commands by prefix and Read, Edit and Write by path'}), so ${odd.length > 1 ? 'they are' : 'it is'} advisory there. Accept it, or write ${odd.length > 1 ? 'them' : 'it'} as Bash(<command> *).`,
    );
}
