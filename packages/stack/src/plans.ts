/**
 * The Gateway's `Plans` port answered by a Registry in this process (packages/gateway plans.ts,
 * ADR-0004): a run's plan is the published version's `version.plan`, proven against
 * `registry/1.1` again here, so the Gateway never starts a plan nobody proved.
 */
import { VersionPlan, check, fail, ok, type Probe, type Result, type RunPlanContract } from '@flowbench/contracts';

/** What the adapter needs of the Registry: its one call. */
export interface RegistryHandle {
  handle(request: unknown): Promise<Result<unknown>>;
}

/** The Gateway's `Plans` (structurally). */
export interface PlansPort {
  plan(project: string, version: number): Promise<Result<{ project: string; version: number; hash: string; harness: string; root: string; plan: RunPlanContract }>>;
  ready(): Promise<Probe>;
}

export function registryPlans(o: { registry: RegistryHandle; newId: () => string; now: () => string }): PlansPort {
  return {
    async plan(project, version) {
      const r = await o.registry.handle({ id: o.newId(), type: 'version.plan', v: 1, at: o.now(), by: { client: 'gateway' }, body: { project, version } });
      if (!r.ok) return r;
      const p = check(VersionPlan, r.value);
      if (!p.ok) return fail('unavailable', `The Registry answered version.plan outside registry/1.1: ${p.error.message}`);
      return ok(p.value);
    },
    async ready() {
      const r = await o.registry.handle({ id: o.newId(), type: 'project.list', v: 1, at: o.now(), by: { client: 'gateway' }, body: { limit: 1 } });
      return r.ok || r.error.code !== 'unavailable' ? { name: 'registry', ok: true } : { name: 'registry', ok: false, reason: r.error.message };
    },
  };
}
