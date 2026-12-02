/**
 * What a test run is pinned to (engine/1 StartRun, finding F3): a project, the harness hash, the
 * place it works in, and one binding per capability its steps need. The values are test values,
 * chosen to pass the contract's own checks (a sha256 hash, a full commit id); nothing reads them as
 * real. Every test that starts a run starts it through `pinFor`, so a change to the start contract is
 * made here once.
 */
import type { Binding, RunPlace, RunPlanContract } from '@flowbench/contracts';

/** The project every test run belongs to. */
export const TEST_PROJECT = 'test-project';
/** A harness hash in the contract's shape: no worker in these tests checks it against files. */
export const TEST_HARNESS = `sha256:${'0'.repeat(64)}`;
/** The place a test run works in: a repository name, a full commit id, the run branch. */
export const TEST_PLACE: RunPlace = { repo: 'test-repo', base: '0'.repeat(40), branch: 'flowbench/run' };

/** The capabilities the plan's agent steps need, each once, in the order first met. */
export function capabilitiesOf(plan: RunPlanContract): string[] {
  const seen = new Set<string>();
  for (const wf of Object.values(plan.workflows))
    for (const s of Object.values(wf.steps)) if (s.kind === 'agent') for (const n of s.needs ?? []) seen.add(n.capability);
  return [...seen];
}

/** One binding per needed capability, to one test server named after it (`<capability>-test`). */
export function bindingsFor(plan: RunPlanContract): Binding[] {
  return capabilitiesOf(plan).map((capability) => ({ capability, servers: [`${capability}-test`] }));
}

/** The pinned part of a start for this plan: project, harness, place (a copy) and bindings. */
export function pinFor(plan: RunPlanContract): { project: string; harness: string; place: RunPlace; bindings: Binding[] } {
  return { project: TEST_PROJECT, harness: TEST_HARNESS, place: { ...TEST_PLACE }, bindings: bindingsFor(plan) };
}
