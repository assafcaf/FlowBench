/**
 * validate(file) → Diagnostic[]: every rule of docs/04-architecture.md §3.
 * Accepts unknown input: S0 (shape, via @flowbench/schema) runs first and stops on errors.
 * Sorted: errors first, then by workflow (file order), then step order; library-level
 * diagnostics come before workflow ones; ties keep rule order.
 */
import { parseWorkflow, type Diagnostic, type WorkflowFile } from '@flowbench/schema';
import { checkConnections, checkPortTypes } from './connections.js';
import { checkContent } from './content.js';
import { Ctx } from './context.js';
import { checkNesting } from './nesting.js';
import { checkEmitted, checkReferences, checkUnique } from './references.js';
import { checkStructure } from './structure.js';
import { checkTargets } from './targets.js';
import { checkNeeds, checkPlugins } from './plugins.js';
import { checkCapabilities } from './capabilities.js';
import { checkMachine, type MachineCheck } from './machine.js';
import { checkRunPlan } from '@flowbench/contracts';
import { Model } from '../compile/model.js';
import { runPlanOf } from '../compile/plan.js';

export { RULES, KNOWN_TOOLS, type RuleInfo } from './rules.js';
export { MAX_ATTEMPTS, MAX_ATTEMPTS_BUDGET, MAX_DEPTH, MAX_FANOUT } from './connections.js';
export { TOKEN_LIMIT } from './content.js';
export { emittedNames } from './references.js';
export { pluginEnv, pluginAuth } from './plugins.js';
export { libraryServers, machineDemand, type MachineCheck } from './machine.js';

/** Parse (S0) then validate. */
export function validate(input: unknown, opts: ValidateOptions = {}): Diagnostic[] {
  const parsed = parseWorkflow(input);
  if (!parsed.ok) return parsed.diagnostics;
  return validateWorkflow(parsed.value, opts);
}

export interface ValidateOptions {
  /** Target ids that replace the file's `harness.targets` (the CLI's --target). */
  targets?: readonly string[];
  /** ADR-0046: the machine to check against (its readiness, and the needs the repo binds); M1–M6. */
  machine?: MachineCheck;
  /** ADR-0068: the installable harness will carry `<namespace>way-of-working`, so it is a name it emits. */
  wayOfWorking?: boolean;
}

/** Semantic rules only, for a value already known to match the schema. */
export function validateWorkflow(file: WorkflowFile, opts: ValidateOptions = {}): Diagnostic[] {
  const ctx = new Ctx(file, opts);
  checkUnique(ctx);
  checkReferences(ctx);
  checkEmitted(ctx);
  checkStructure(ctx);
  checkConnections(ctx);
  checkPortTypes(ctx);
  checkNesting(ctx);
  checkContent(ctx);
  checkTargets(ctx);
  checkPlugins(ctx);
  checkNeeds(ctx);
  checkCapabilities(ctx);
  checkPlan(ctx, opts);
  // a version that does not compile is not judged against a machine: its own errors come first
  if (!hasErrors(ctx.diags)) checkMachine(ctx, opts.machine, opts.targets);
  return sortDiagnostics(ctx, ctx.diags);
}

export const hasErrors = (diags: Diagnostic[]): boolean => diags.some((d) => d.level === 'error');

/**
 * F28: a workflow no other rule refuses makes a run plan the engine accepts (`checkRunPlan`, the
 * engine's own proof), so "valid" always means "can run": a gap between the rules and the plan is
 * named here, before publish, never found by the Registry or mid-run.
 */
function checkPlan(ctx: Ctx, opts: ValidateOptions): void {
  if (hasErrors(ctx.diags)) return;
  const proven = checkRunPlan(runPlanOf(new Model(ctx.file), opts.targets), ctx.file.root);
  if (proven.ok) return;
  const root = ctx.file.workflows.findIndex((w) => w.id === ctx.file.root);
  ctx.report('F28', { workflow: ctx.file.root, pointer: `/workflows/${String(Math.max(root, 0))}` }, `This workflow cannot run as written: ${proven.error.message.replace(/^The run plan is not valid: /, '')} Change the artifact paths or texts it names so every {…} is one the engine fills there.`);
}

function sortDiagnostics(ctx: Ctx, diags: Diagnostic[]): Diagnostic[] {
  const key = (d: Diagnostic): [number, number, number] => {
    const level = d.level === 'error' ? 0 : 1;
    const wfId = d.at.workflow;
    if (wfId === undefined) return [level, -1, 0];
    const wi = ctx.wfIndex.get(wfId) ?? Number.MAX_SAFE_INTEGER;
    const g = ctx.fg.graphs.get(wfId);
    if (!g) return [level, wi, 0];
    let si = -1;
    if (d.at.step !== undefined) si = g.order.get(d.at.step) ?? -1;
    else if (d.at.connection !== undefined) {
      const c = g.wf.connections.find((x) => x.id === d.at.connection);
      si = c ? (g.order.get(c.from.step) ?? -1) + 0.5 : g.steps.length;
    }
    return [level, wi, si];
  };
  return diags
    .map((d, i) => ({ d, i, k: key(d) }))
    .sort((x, y) => x.k[0] - y.k[0] || x.k[1] - y.k[1] || x.k[2] - y.k[2] || x.i - y.i)
    .map((x) => x.d);
}
