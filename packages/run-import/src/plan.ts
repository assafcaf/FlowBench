/**
 * An old run's plan: its own `definition.json`, compiled by today's compiler (CONV2). The compile
 * is passed in, so this stays pure; the command passes `openCompiler({kit: KIT}).value.plan`.
 * A definition that is missing, is not a workflow document or does not compile gives no plan, and
 * says why: an imported run never shows a plan made up for it.
 */
import { WorkflowDocument, check, type CompilerAnswer } from '@flowbench/contracts';
import type { PlanOutcome } from './convert.js';

export type Compile = (doc: WorkflowDocument) => CompilerAnswer<'plan.compile'>;

export function planOf(definition: string | undefined, compile: Compile): PlanOutcome {
  if (definition === undefined) return { compiled: false, why: 'the run folder has no definition.json' };
  let v: unknown;
  try {
    v = JSON.parse(definition);
  } catch {
    return { compiled: false, why: 'its definition.json is not JSON' };
  }
  const doc = check(WorkflowDocument, v);
  if (!doc.ok) return { compiled: false, why: `its definition.json is not a flowbench.workflow/v1 document (${doc.error.message})` };
  let a: CompilerAnswer<'plan.compile'>;
  try {
    a = compile(doc.value);
  } catch (e) {
    return { compiled: false, why: `the compiler failed on its definition.json (${e instanceof Error ? e.message : String(e)})` };
  }
  if (a.runnable) return { compiled: true, plan: a.plan };
  const errors = a.problems.filter((p) => p.level === 'error');
  const shown = (errors.length ? errors : a.problems).slice(0, 3).map((p) => p.message);
  return { compiled: false, why: `its definition.json does not compile now: ${shown.join('; ')}` };
}
