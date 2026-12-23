/**
 * The Registry as the Gateway reaches it (`registry/1.1`, ADR-0013): one call, `handle(request)`,
 * and its readiness. A port, not the Registry itself: the composition root passes the Registry
 * opened in-process today (ADR-0004), and a client of its API once it runs as its own process. The
 * Gateway does not depend on the Registry package (architecture.json).
 *
 * Every answer is proven against the Registry's contract before it is used or passed on (R4): an
 * answer in another shape is the Registry's fault, named, never a person's.
 */
import { PublishedVersion, RegistryAnswers, VersionBuild, VersionPlan, fail, readAnswer, readRegistryEvents, ok, type Probe, type Readiness, type RequestEnvelope, type Result } from '@flowbench/contracts';
import type { z } from 'zod';
import type { Plans, RunnableVersion } from './plans.js';

export interface RegistryPort {
  handle(request: RequestEnvelope): Promise<Result<unknown>>;
  ready(): Promise<Result<Readiness>>;
}

/** Who the Gateway is when it asks the Registry on its own account (a run's plan). */
export const GATEWAY_CLIENT = 'gateway';

/** The schema the Registry answers `type` with, when `type` is one of its requests. */
function answerOf(type: string): z.ZodType | undefined {
  return Object.hasOwn(RegistryAnswers, type) ? RegistryAnswers[type as keyof typeof RegistryAnswers] : undefined;
}

function proven<S extends z.ZodType>(type: string, schema: S, value: unknown): Result<z.infer<S>> {
  const p = readAnswer(schema, value);
  return p.ok ? p : fail('unavailable', `The Registry answered "${type}" with something registry/1.1 does not allow: ${p.error.message}`);
}

/**
 * Pass a request to the Registry and prove its answer by the schema of its type. A refusal travels
 * on as the Registry gave it; an answer the contract does not allow is `unavailable`.
 */
export async function askRegistry(registry: RegistryPort, request: RequestEnvelope): Promise<Result<unknown>> {
  const schema = answerOf(request.type);
  const answer = await registry.handle(request);
  if (!answer.ok) return answer;
  // the Registry refuses a type it does not know, so an answer to one is its fault too
  if (schema === undefined) return fail('unavailable', `The Registry answered "${request.type}", which registry/1.1 has no answer for. Nothing was passed on.`);
  if (request.type === 'events.read') {
    // the event union is open (ADR-0055): a type a newer Registry added is passed on for the client to skip
    const page = readRegistryEvents(answer.value);
    return page.ok ? ok(answer.value) : fail('unavailable', `The Registry answered "events.read" with something registry/1.1 does not allow: ${page.error.message}`);
  }
  return proven(request.type, schema, answer.value);
}

/** The Registry's readiness as one of the Gateway's checks. */
export async function registryProbe(registry: RegistryPort): Promise<Probe> {
  const r = await registry.ready();
  if (!r.ok) return { name: 'registry', ok: false, reason: r.error.message };
  if (r.value.ready) return { name: 'registry', ok: true };
  const why = r.value.checks.flatMap((c) => (c.ok ? [] : [c.reason]));
  return { name: 'registry', ok: false, reason: `The Registry is not ready: ${why.length > 0 ? why.join('; ') : 'it gives no reason'}` };
}

/** Plans (GW5) from the Registry's `version.plan`: the plan, its hash and its harness, proven. */
export function registryPlans(registry: RegistryPort, ids: { now: () => number; requestId: () => string }): Plans {
  return {
    async plan(project, version): Promise<Result<RunnableVersion>> {
      const r = await registry.handle({ id: ids.requestId(), type: 'version.plan', v: 1, at: new Date(ids.now()).toISOString(), by: { client: GATEWAY_CLIENT }, body: { project, version } });
      if (!r.ok) return r;
      const p = proven('version.plan', VersionPlan, r.value);
      if (!p.ok) return p;
      return ok({ project: p.value.project, version: p.value.version, hash: p.value.hash, harness: p.value.harness, root: p.value.root, plan: p.value.plan });
    },
    async doc(project, version) {
      const r = await registry.handle({ id: ids.requestId(), type: 'version.get', v: 1, at: new Date(ids.now()).toISOString(), by: { client: GATEWAY_CLIENT }, body: { project, version } });
      if (!r.ok) return r;
      const p = proven('version.get', PublishedVersion, r.value);
      return p.ok ? ok(p.value.doc) : p;
    },
    async build(project, version) {
      const r = await registry.handle({ id: ids.requestId(), type: 'version.build', v: 1, at: new Date(ids.now()).toISOString(), by: { client: GATEWAY_CLIENT }, body: { project, version } });
      if (!r.ok) return r;
      const p = proven('version.build', VersionBuild, r.value);
      return p.ok ? ok(p.value.build) : p;
    },
    ready: () => registryProbe(registry),
  };
}
