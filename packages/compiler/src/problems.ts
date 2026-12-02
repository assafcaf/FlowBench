/**
 * The compiler's findings, in the contract's words (`CompilerProblem`), within the bound an answer
 * carries (K3): past it, the first ones and one more that says how many were left out.
 */
import { COMPILER_LIMITS, type CompilerProblem } from '@flowbench/contracts';
import type { Diagnostic } from '@flowbench/schema';

/** Where a finding points: the workflow, then the step or connection, then the port; or the entity it names. */
function whereOf(d: Diagnostic): string | undefined {
  const at = d.at;
  const parts = [at.workflow, at.step ?? at.connection, at.port].filter((p): p is string => p !== undefined && p !== '');
  if (parts.length > 0) return parts.join('.');
  if (at.entity !== undefined) return `${at.entity.kind} ${at.entity.name}`;
  return undefined;
}

export function problemOf(d: Diagnostic): CompilerProblem {
  const where = whereOf(d);
  return { rule: d.rule, level: d.level, message: d.message, ...(where === undefined ? {} : { where }), ...(d.at.pointer === undefined ? {} : { pointer: d.at.pointer }) };
}

/** Errors first, then warnings, each in the compiler's order, bounded (K3). */
export function problemsOf(ds: readonly Diagnostic[]): CompilerProblem[] {
  const all = [...ds.filter((d) => d.level === 'error'), ...ds.filter((d) => d.level === 'warning')].map(problemOf);
  const max = COMPILER_LIMITS.problems;
  if (all.length <= max) return all;
  const kept = all.slice(0, max - 1);
  const left = all.length - kept.length;
  const errorsLeft = all.slice(max - 1).some((p) => p.level === 'error');
  return [...kept, { rule: 'K3', level: errorsLeft ? 'error' : 'warning', message: `And ${String(left)} more problems, left out of this answer.` }];
}
