/**
 * The Registry's `Definitions` port, served by the Compiler: whoever starts the Registry passes
 * `definitionsOf(compiler)` in (the Registry never depends on the compiler, architecture.json). It
 * answers what the port asks for: the run plan and harness hash of a document that compiles, or the
 * errors that stop it, in the Registry's `Problem` shape and bounds (G6, K6).
 */
import { REGISTRY_LIMITS, type CompilerProblem, type Problem, type WorkflowDocument } from '@flowbench/contracts';
import type { Compiler } from './compiler.js';

/** What the Registry's port is (structurally: `@flowbench/registry`'s `Definitions`). */
export interface RegistryDefinitions {
  readonly compiler: string;
  compile(doc: WorkflowDocument): Promise<unknown>;
}

/** Text within `max` characters: longer text keeps its start and ends in "…" (K6). */
export function within(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/**
 * A compiler finding as the Registry keeps it: the sentence for a person, its rule as a field
 * (never in the text: whoever shows the message shows no code), and where it points.
 */
export function registryProblem(p: CompilerProblem): Problem {
  const max = REGISTRY_LIMITS.problemChars;
  return { message: within(p.message, max), rule: p.rule, ...(p.where === undefined ? {} : { where: within(p.where, max) }) };
}

export function definitionsOf(compiler: Compiler): RegistryDefinitions {
  return {
    compiler: compiler.name,
    compile(doc: WorkflowDocument): Promise<unknown> {
      const a = compiler.plan(doc);
      if (a.runnable) return Promise.resolve({ runnable: true, plan: a.plan, harness: a.harness, build: a.build });
      // a version that does not compile keeps the errors that stop it; its warnings are the editor's
      const errors = a.problems.filter((p) => p.level === 'error');
      return Promise.resolve({ runnable: false, problems: errors.map(registryProblem) });
    },
  };
}
