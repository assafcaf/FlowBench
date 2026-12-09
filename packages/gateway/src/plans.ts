/**
 * Where a run's plan comes from (GW5): the Registry's `version.plan`. The Gateway asks for a
 * published version; the plan, its hash and the harness it runs with come back, proven, or a
 * refusal (a version that does not compile, an unknown project). The client never sends a plan.
 *
 * A port, not the Registry itself: the composition root wires it to the Registry in-process today
 * (ADR-0004) and over its API when the Registry runs as its own process; the Gateway does not change.
 */
import type { KeptBuild, Probe, Result, RunPlanContract, WorkflowDocument } from '@flowbench/contracts';

/** A published version, ready to run. */
export interface RunnableVersion {
  project: string;
  version: number;
  /** The version's document hash (`sha256:…`): the run pins it. */
  hash: string;
  /** The version's pin: the hash of its build's intent files (`sha256:…`, finding F3, ADR-0058). */
  harness: string;
  /** The root workflow the run starts. */
  root: string;
  plan: RunPlanContract;
}

export interface Plans {
  plan(project: string, version: number): Promise<Result<RunnableVersion>>;
  /** ADR-0056: the version's document, which the Compiler dresses the run's branch from. */
  doc(project: string, version: number): Promise<Result<WorkflowDocument>>;
  /** ADR-0058: the version's build, what a run dresses as it is (nothing is compiled again). */
  build(project: string, version: number): Promise<Result<KeptBuild>>;
  ready(): Promise<Probe>;
}
