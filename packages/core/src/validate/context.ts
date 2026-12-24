import type {
  AgentDef,
  ArtifactType,
  Diagnostic,
  DiagnosticTarget,
  Param,
  PluginDef,
  RuleDef,
  RuleId,
  ScriptDef,
  SkillDef,
  Step,
  Workflow,
  WorkflowFile,
} from '@flowbench/schema';
import { filePorts, fileGraph, withStepNames, type FileGraph, type StepPorts, type WorkflowGraph } from '../graph/index.js';
import type { HookEnforcement, ToolServers } from '@flowbench/contracts';
import { RULES } from './rules.js';

const firstBy = <T extends { name: string }>(xs: T[]) => {
  const m = new Map<string, T>();
  for (const x of xs) if (!m.has(x.name)) m.set(x.name, x);
  return m;
};

/** Everything a check needs, computed once. */
import { targetConfigs } from '../compile/targets/config.js';
import { must } from '../fault.js';

export class Ctx {
  readonly diags: Diagnostic[] = [];
  readonly agents: Map<string, AgentDef>;
  readonly skills: Map<string, SkillDef>;
  readonly rules: Map<string, RuleDef>;
  readonly artifacts: Map<string, ArtifactType>;
  readonly scripts: Map<string, ScriptDef>;
  readonly plugins: Map<string, PluginDef>;
  readonly params: Map<string, Param>;
  readonly fg: FileGraph;
  readonly ports: Map<string, Map<string, StepPorts>>;
  readonly wfIndex = new Map<string, number>();
  readonly ns: string;

  /** The target ids validation is for: `opts.targets`, else the file's, default ["claude"]. */
  readonly targetIds: string[];
  /** How many of `targetIds` were listed (`opts.targets` or the file's); the rest are agents' harnesses (ADR-0043). */
  readonly listedTargets: number;

  /** The file being checked, every block named (`withStepNames`), so messages name blocks as the
   *  canvas shows them. Pointers are unchanged: naming adds no step and moves none. */
  readonly file: WorkflowFile;

  /** ADR-0047: what tool servers each harness takes on the machine checked against, when there is one (its readiness). */
  readonly machineToolServers: ReadonlyMap<string, ToolServers>;

  /** QA P15-5: whether each harness runs its hooks in an engine run on the machine checked against, when there is one (its readiness). */
  readonly machineHooks: ReadonlyMap<string, HookEnforcement>;

  /** ADR-0068: the harness carries the suggested way of working (an installable harness asked for it). */
  readonly wayOfWorking: boolean;

  constructor(input: WorkflowFile, opts: { targets?: readonly string[]; wayOfWorking?: boolean | undefined; machine?: { readiness: { harnesses: ReadonlyArray<{ harness: string; toolServers?: ToolServers | undefined; hooks?: HookEnforcement | undefined }> } } } = {}) {
    const file = withStepNames(input);
    this.file = file;
    this.wayOfWorking = opts.wayOfWorking === true;
    this.machineToolServers = new Map((opts.machine?.readiness.harnesses ?? []).flatMap((h) => (h.toolServers === undefined ? [] : [[h.harness, h.toolServers] as const])));
    this.machineHooks = new Map((opts.machine?.readiness.harnesses ?? []).flatMap((h) => (h.hooks === undefined ? [] : [[h.harness, h.hooks] as const])));
    this.targetIds = targetConfigs(file, opts.targets).map((t) => t.id);
    this.listedTargets = opts.targets?.length ? opts.targets.length : Math.max(1, file.harness.targets?.length ?? 0);
    const lib = file.library;
    this.agents = firstBy(lib.agents);
    this.skills = firstBy(lib.skills);
    this.rules = firstBy(lib.rules);
    this.artifacts = firstBy(lib.artifacts);
    this.scripts = firstBy(lib.scripts);
    this.plugins = firstBy(lib.plugins ?? []);
    this.params = firstBy(file.params ?? []);
    this.fg = fileGraph(file);
    this.ns = file.harness.namespace ?? '';
    this.ports = filePorts(file);
    file.workflows.forEach((w, i) => {
      if (!this.wfIndex.has(w.id)) this.wfIndex.set(w.id, i);
    });
  }

  /** The distinct workflows (first of each id) with their index in the file. */
  *workflows(): Generator<{ wf: Workflow; wi: number; g: WorkflowGraph }> {
    for (const [id, wi] of this.wfIndex) yield { wf: must(this.file.workflows[wi], 'this.file.workflows[wi]'), wi, g: must(this.fg.graphs.get(id), 'this.fg.graphs.get(id)') };
  }

  portsOf(wf: Workflow, stepId: string): StepPorts | undefined {
    return this.ports.get(wf.id)?.get(stepId);
  }

  /** The main workflow (`root`): the one the file opens on; people start it. */
  isRoot(wf: Workflow): boolean {
    return wf.id === this.file.root;
  }

  /** Whether some Workflow block runs this workflow: then it is a sub-workflow. */
  usedAsBlock(id: string): boolean {
    for (const g of this.fg.graphs.values()) if (g.steps.some((s) => s.kind === 'workflow' && s.workflow === id)) return true;
    return false;
  }

  report(rule: RuleId, at: DiagnosticTarget, message: string, fix?: Diagnostic['fix']): void {
    const info = RULES[rule];
    if (!info) throw new Error(`unknown rule ${rule}`);
    this.diags.push({ rule, level: info.level, message, at, ...(fix ? { fix } : {}) });
  }
}

/** Pointer + ids for a step. */
export function stepAt(wf: Workflow, wi: number, step: Step, tail = ''): DiagnosticTarget {
  const si = wf.steps.indexOf(step);
  return { workflow: wf.id, step: step.id, pointer: `/workflows/${wi}/steps/${si}${tail}` };
}

export function connAt(wf: Workflow, wi: number, ci: number, tail = ''): DiagnosticTarget {
  const c = must(wf.connections[ci], 'wf.connections[ci]');
  return { workflow: wf.id, connection: c.id, pointer: `/workflows/${wi}/connections/${ci}${tail}` };
}

/** `"Plan"` — a step by its name, quoted; falls back to the id. */
export function q(g: WorkflowGraph, id: string): string {
  return `"${g.byId.get(id)?.name ?? id}"`;
}

export const quote = (s: string): string => `"${s}"`;

/** "a plan" / "an artifact": the article for an artifact type name. */
export const a = (word: string): string => (/^[aeiou]/i.test(word) ? `an ${word}` : `a ${word}`);

export const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

export const list = (xs: string[]): string => xs.map(quote).join(', ');

/** The end of an F1 message: the names to pick from (or that there are none yet), then how to add one. */
export const pickOr = (names: Iterable<string>, add: string): string => {
  const xs = [...names];
  return xs.length ? `Pick one of: ${list(xs)}, or ${add}.` : `There are none yet: ${add}.`;
};
