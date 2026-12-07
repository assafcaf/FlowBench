/**
 * M1–M6: a version checked against the machine it would run on (ADR-0046 §5). The machine's
 * readiness (the engine's one answer) is an optional input: with it, every gap that would stop a
 * run of this version there is a finding, worded by `machineGaps`, the function the engine's
 * admit uses too, so a screen and a start refuse for the same reasons.
 *
 * What the version asks of the machine (`machineDemand`): the harness of every agent step, and
 * the tool server of every need the run binds: as the machine defines it when it does
 * (FLOWBENCH_ENGINE_SERVERS, the definition the engine runs), else as the Library's plugin does.
 */
import { factsOfServer, machineGaps, unlistedServers, type GapKind, type MachineDemand, type MachineReadiness, type PlanServer, type ServerFacts } from '@flowbench/contracts';
import type { DiagnosticTarget, McpServerDef, RuleId, WorkflowFile } from '@flowbench/schema';
import { harnessOfAgent, runHarnesses } from '../compile/targets/config.js';
import { needsOf, type NeedBinding } from '../needs/index.js';
import { stepAt, type Ctx } from './context.js';

/** The machine a version is checked against: its readiness, and the needs a repo binds there. */
export interface MachineCheck {
  readiness: MachineReadiness;
  /** The run's bindings (`runBindings` in the repo); without them only harnesses are checked. */
  bindings?: readonly NeedBinding[];
}

const RULE: Readonly<Record<GapKind, RuleId>> = { harness: 'M1', program: 'M1', 'sign-in': 'M2', transport: 'M4', secret: 'M5', 'server-program': 'M6', 'server-check': 'M7', 'secret-reach': 'M8', 'server-unlisted': 'M9' };

/** A Library server in the plan's shape, the one definition the engine reads too (ADR-0047); F22 judges a missing command or url. */
function libraryDef(def: McpServerDef): PlanServer {
  return def.transport === 'stdio' ? { transport: 'stdio' as const, command: def.command ?? '', args: def.args ?? [], env: def.env ?? {} } : { transport: def.transport, url: def.url ?? '', headers: def.headers ?? {} };
}

/** A Library server as facts. */
function libraryFacts(def: McpServerDef): ServerFacts {
  return factsOfServer(def.name, libraryDef(def));
}

/** Every server the file's Library plugins define, as facts (ADR-0047): what Settings › Runs shows per server. */
export function libraryServers(file: WorkflowFile): Array<ServerFacts & { plugin: string; def: PlanServer }> {
  const out: Array<ServerFacts & { plugin: string; def: PlanServer }> = [];
  for (const p of file.library.plugins ?? []) for (const x of p.servers) if (!out.some((o) => o.name === x.name)) out.push({ ...libraryFacts(x), plugin: p.name, def: libraryDef(x) });
  return out;
}

/**
 * What a run of `file` asks of a machine: every harness its agent steps run on, every server the
 * bindings give a step and every server of its agents' own plugins (ADR-0047), with the harnesses
 * of the agents given it. A bound server neither the machine nor the Library defines is in
 * `undefinedServers`.
 */
export function machineDemand(file: WorkflowFile, readiness: Pick<MachineReadiness, 'servers'>, bindings: readonly NeedBinding[] = [], targets?: readonly string[]): { demand: MachineDemand; undefinedServers: Array<{ capability: string; server: string }> } {
  const harnesses = runHarnesses(file, targets);
  const agents = new Map(file.library.agents.map((a) => [a.name, a]));
  const byNeed = new Map<string, Set<string>>();
  const byPlugin = new Map<string, Set<string>>();
  for (const wf of file.workflows)
    for (const s of wf.steps) {
      if (s.kind !== 'agent') continue;
      const a = agents.get(s.agent);
      if (a === undefined) continue;
      const h = harnessOfAgent(file, a, targets);
      for (const n of needsOf(s)) byNeed.set(n.capability, (byNeed.get(n.capability) ?? new Set<string>()).add(h));
      for (const p of a.plugins ?? []) byPlugin.set(p, (byPlugin.get(p) ?? new Set<string>()).add(h));
    }
  const machine = new Map(readiness.servers.map((x) => [x.name, x]));
  const library = new Map((file.library.plugins ?? []).flatMap((p) => p.servers.map((x) => [x.name, x] as const)));
  const servers: MachineDemand['servers'][number][] = [];
  const undefinedServers: Array<{ capability: string; server: string }> = [];
  for (const b of bindings)
    for (const server of b.servers) {
      const m = machine.get(server);
      const l = library.get(server);
      const f = m ?? (l === undefined ? undefined : libraryFacts(l));
      if (f === undefined) {
        undefinedServers.push({ capability: b.capability, server });
        continue;
      }
      servers.push({ server, usedBy: `the run's ${b.capability}`, transport: f.transport, harnesses: [...(byNeed.get(b.capability) ?? [])], secrets: [...f.secrets], ...(f.program !== undefined ? { program: f.program } : {}) });
    }
  for (const [plugin, on] of byPlugin)
    for (const def of (file.library.plugins ?? []).find((p) => p.name === plugin)?.servers ?? []) {
      const f = machine.get(def.name) ?? libraryFacts(def);
      if (servers.some((x) => x.server === def.name)) continue;
      servers.push({ server: def.name, usedBy: `plugin "${plugin}"`, transport: f.transport, harnesses: [...on], secrets: [...f.secrets], ...(f.program !== undefined ? { program: f.program } : {}) });
    }
  return { demand: { harnesses, servers }, undefinedServers };
}

/** Where a harness's finding points: the first agent step that runs on it. */
function harnessAt(ctx: Ctx, harness: string, targets: readonly string[] | undefined): DiagnosticTarget {
  for (const [wi, wf] of ctx.file.workflows.entries())
    for (const s of wf.steps) {
      if (s.kind !== 'agent') continue;
      const a = ctx.agents.get(s.agent);
      if (a !== undefined && harnessOfAgent(ctx.file, a, targets) === harness) return stepAt(wf, wi, s, '/agent');
    }
  return { workflow: ctx.file.root };
}

/** Where a server's finding points: the plugin that defines it, else the workflow. */
function serverAt(ctx: Ctx, server: string): DiagnosticTarget {
  const p = (ctx.file.library.plugins ?? []).find((x) => x.servers.some((s) => s.name === server));
  return p === undefined ? { workflow: ctx.file.root } : { entity: { kind: 'plugin', name: p.name } };
}

export function checkMachine(ctx: Ctx, m: MachineCheck | undefined, targets: readonly string[] | undefined): void {
  if (m === undefined) return;
  const { demand, undefinedServers } = machineDemand(ctx.file, m.readiness, m.bindings, targets);
  for (const u of undefinedServers)
    ctx.report('M6', { workflow: ctx.file.root }, `The ${u.capability} this run binds is the tool server "${u.server}", and neither this machine nor the Library defines it. Pick a plugin that provides ${u.capability} for this repository.`);
  // P13-2: a server only the machine defines can't be given to any step (ADR-0047)
  const library = (ctx.file.library.plugins ?? []).flatMap((p) => p.servers.map((x) => x.name));
  for (const g of [...machineGaps(demand, m.readiness), ...unlistedServers(m.readiness, library)]) {
    const rule = g.kind === 'sign-in' && g.level === 'warning' ? 'M3' : RULE[g.kind];
    ctx.report(rule, g.server !== undefined ? serverAt(ctx, g.server) : g.harness !== undefined ? harnessAt(ctx, g.harness, targets) : { workflow: ctx.file.root }, g.message);
  }
}
