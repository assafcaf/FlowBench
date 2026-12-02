/** Workflows the suites run: the real ones from the stress rounds, the repo's examples, and generated ones. */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RunPlanContract } from '@flowbench/contracts';
import { checkRun, compiler, explain, paramsFor, readDefinition, type LogEvent, type OracleReport } from '@flowbench/testkit';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');

/** The workflows real runs executed in stress rounds 1-6 (tests/scenarios/workflows). */
export const SCENARIO_WORKFLOWS = ['mini', 'stress', 'copies', 'fruit-note', 'feature-lab-v5', 'feature-lab-v6', 'feature-lab-v8', 'doc-pass-v2', 'ship-v2'] as const;

export interface Compiled {
  name: string;
  /** The workflow file as read (unknown: the compiler and the oracle each prove the part they read). */
  file: unknown;
  plan: RunPlanContract;
  workflow: string;
}

const compileWith = await compiler();

export function compile(file: unknown, name = 'workflow'): Compiled {
  readDefinition(file); // fail here, with the field named, rather than deep inside the oracle
  const r = compileWith(file);
  if (!r.ok) throw new Error(`${name} does not compile: ${JSON.stringify(r.diagnostics.slice(0, 3))}`);
  return { name, file, plan: r.value.plan, workflow: r.value.workflow };
}

const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'));

export function scenario(name: string): Compiled {
  return compile(readJson(join(ROOT, 'tests/scenarios/workflows', `${name}.json`)), name);
}

export function example(path: string): Compiled {
  return compile(readJson(join(ROOT, path)), path);
}

/** Every repository value the plan names, as Repos would resolve them. */
export const paramsOf = (plan: RunPlanContract): Record<string, string> => paramsFor(plan);

/** Check a log against every invariant; throws with a readable list. */
export function holds(c: Compiled, events: readonly LogEvent[], extra = ''): OracleReport {
  const r = checkRun({ events, plan: c.plan, definition: c.file });
  if (r.violations.length) throw new Error(`${c.name}${extra}: ${r.violations.length} invariant violation(s)\n${explain(r.violations)}`);
  return r;
}

/** The events of one type, narrowed to that type. */
export function ofType<T extends LogEvent['type']>(events: readonly LogEvent[], type: T): Array<Extract<LogEvent, { type: T }>> {
  return events.filter((e): e is Extract<LogEvent, { type: T }> => e.type === type);
}
