/**
 * The Definitions port: how the Registry asks a compiler whether a document compiles, and to what
 * run plan. The Registry does not depend on the compiler (architecture.json): whoever starts the
 * Registry passes one in, as the engine's composition root passes in the bash it runs scripts with.
 *
 * What a compiler answers is outside input (R4): its shape is proven here, and a plan it gives is
 * proven by `checkRunPlan` before the Registry keeps it. A compiler that breaks this contract is a
 * fault, never a version kept with a plan nobody proved.
 */
import { DocHash, KeptBuild, Problem, REGISTRY_LIMITS, checkRunPlan, readAnswer, type WorkflowDocument } from '@flowbench/contracts';
import { z } from 'zod';
import { sentenceOf } from './problems.js';
import type { Compiled } from './store.js';

export interface Definitions {
  /** The compiler's name and version, kept with every version it judges (`@flowbench/core 0.1.0`). */
  readonly compiler: string;
  /**
   * `{runnable: true, plan, harness, build}` when `doc` compiles, where `harness` is the pin (the hash
   * of the build's intent files, `sha256:<hex>`) and `build` the harness the plan runs with
   * (ADR-0058); else `{runnable: false, problems}` (at least one).
   */
  compile(doc: WorkflowDocument): Promise<unknown>;
}

const Answer = z.discriminatedUnion('runnable', [z.strictObject({ runnable: z.literal(true), plan: z.unknown(), harness: DocHash, build: KeptBuild }), z.strictObject({ runnable: z.literal(false), problems: z.tuple([Problem], Problem) })]);

/** A compiler broke the Definitions contract: what it gave, said plainly. */
export class DefinitionsFault extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DefinitionsFault';
  }
}

/**
 * Compile `doc` through the port and prove the answer. More problems than the Registry keeps
 * (G6) are kept as the first ones and one more that says how many were left out.
 */
export async function compileProven(definitions: Definitions, doc: WorkflowDocument): Promise<{ compiled: Compiled; build?: KeptBuild }> {
  let raw: unknown;
  try {
    raw = await definitions.compile(doc);
  } catch (e) {
    // a compiler that throws broke the port's contract: named as the compiler's fault, never as the database's
    throw new DefinitionsFault(`The compiler ${definitions.compiler} failed on this workflow: ${e instanceof Error ? e.message : String(e)}`);
  }
  // ADR-0055: a field a newer compiler added is dropped, never a reason to refuse its answer
  const answer = readAnswer(Answer, raw);
  if (!answer.ok) throw new DefinitionsFault(`The compiler ${definitions.compiler} answered in a shape the Registry does not read: ${answer.error.message}`);
  const a = answer.value;
  if (!a.runnable) {
    const max = REGISTRY_LIMITS.problems;
    // the sentence alone, the rule as a field, whichever way the compiler wrote it
    const first = sentenceOf(a.problems[0]);
    const rest = a.problems.slice(1).map(sentenceOf);
    if (a.problems.length <= max) return { compiled: { runnable: false, problems: [first, ...rest] } };
    return { compiled: { runnable: false, problems: [first, ...rest.slice(0, max - 2), { message: `And ${String(a.problems.length - (max - 1))} more problems.` }] } };
  }
  const plan = checkRunPlan(a.plan, doc.root);
  if (!plan.ok) throw new DefinitionsFault(`The compiler ${definitions.compiler} gave a run plan that does not hold: ${plan.error.message}`);
  return { compiled: { runnable: true, plan: plan.value, harness: a.harness }, build: a.build };
}
