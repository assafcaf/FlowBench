/** Workflows the suites run: the real ones from the stress rounds, the repo's examples, and generated ones. */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runPlan, type RunPlan } from '@flowbench/core';
import type { WorkflowFile } from '@flowbench/schema';
import { checkRun, explain, paramsFor, type LogEvent, type OracleReport } from '@flowbench/testkit';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');

/** The workflows real runs executed in stress rounds 1-6 (tests/scenarios/workflows). */
export const SCENARIO_WORKFLOWS = ['mini', 'stress', 'copies', 'fruit-note', 'feature-lab-v5', 'feature-lab-v6', 'feature-lab-v8', 'doc-pass-v2', 'ship-v2'] as const;

export interface Compiled {
  name: string;
  file: WorkflowFile;
  plan: RunPlan;
  workflow: string;
}

export function compile(file: WorkflowFile, name = file.harness?.name ?? 'workflow'): Compiled {
  const r = runPlan(file);
  if (!r.ok) throw new Error(`${name} does not compile: ${JSON.stringify(r.diagnostics.slice(0, 3))}`);
  const workflow = r.plan.entries[0]?.workflow ?? Object.values(r.plan.workflows).find((w) => w.isRoot)!.id;
  return { name, file, plan: r.plan, workflow };
}

export function scenario(name: (typeof SCENARIO_WORKFLOWS)[number] | string): Compiled {
  const file = JSON.parse(readFileSync(join(ROOT, 'tests/scenarios/workflows', `${name}.json`), 'utf8')) as WorkflowFile;
  return compile(file, name);
}

export function example(path: string): Compiled {
  return compile(JSON.parse(readFileSync(join(ROOT, path), 'utf8')) as WorkflowFile, path);
}

/** Every repository value the plan names, as Repos would resolve them. */
export const paramsOf = (plan: RunPlan): Record<string, string> => paramsFor(plan);

/** Check a log against every invariant; throws with a readable list. */
export function holds(c: Compiled, events: readonly LogEvent[], extra = ''): OracleReport {
  const r = checkRun({ events, plan: c.plan, definition: c.file });
  if (r.violations.length) throw new Error(`${c.name}${extra}: ${r.violations.length} invariant violation(s)\n${explain(r.violations)}`);
  return r;
}

/** The events of one type, typed loosely. */
export const ofType = (events: readonly LogEvent[], type: string) => events.filter((e) => e.type === type);
