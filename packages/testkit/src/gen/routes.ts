/**
 * Every route a plan may hold, on every branch (design review F2, 2026-12-02). The compiler only
 * ever writes some shapes (a check's pass is always `go`), but the engine runs any plan that passes
 * `checkRunPlan`, so it must keep its guarantees for every shape the contract allows: `go`, `loop`
 * and `halt`, on a script's or check's pass and fail and on each gate answer.
 *
 * `routeVariants` rewrites a compiled plan's routes from a seed, keeps it valid under the contract
 * (it proves the result), and says what it changed so a failure can be replayed and read.
 */
import { checkRunPlan, type PlanRoute, type RunPlanContract } from '@flowbench/contracts';
import type { Rng } from '../rng.js';

/** One rewritten branch: where, and the shape it now has. */
export interface RouteChange {
  where: string;
  to: 'go' | 'loop' | 'halt';
}

export interface RouteVariant {
  plan: RunPlanContract;
  changes: RouteChange[];
}

/** The shapes a branch can take, in the contract's order. */
export const ROUTE_SHAPES = ['go', 'loop', 'halt'] as const;

/**
 * Rewrite each branch with chance `p` (default 0.5) to a shape picked at random, or to `only`
 * when given. A loop goes back to a step of an earlier stage (none on the first stage: then the
 * branch halts instead), at most 1 to 3 times, and halts when spent. `avoid` leaves a branch as it
 * was for a shape a known, reported bug cannot take yet (each use names its finding).
 */
export function routeVariants(plan: RunPlanContract, root: string, r: Rng, o: { p?: number; only?: (typeof ROUTE_SHAPES)[number]; avoid?: (branch: string, shape: (typeof ROUTE_SHAPES)[number]) => boolean } = {}): RouteVariant {
  const next = structuredClone(plan);
  const changes: RouteChange[] = [];
  for (const [wfKey, wf] of Object.entries(next.workflows)) {
    const stageOf = new Map<string, number>();
    wf.stages.forEach((st, i) => {
      for (const s of st) stageOf.set(s, i);
    });
    const rewrite = (stepId: string, branch: string, label = branch): PlanRoute | undefined => {
      if (!r.chance(o.p ?? 0.5)) return undefined;
      const shape = o.only ?? r.pick(ROUTE_SHAPES);
      if (o.avoid?.(branch, shape) === true) return undefined;
      const at = stageOf.get(stepId) ?? 0;
      const earlier = wf.stages.slice(0, at).flat();
      const where = `${wfKey}.${stepId} ${label}`;
      if (shape === 'loop' && earlier.length > 0) {
        changes.push({ where, to: 'loop' });
        return { loop: { key: `variant:${wfKey}.${stepId}.${branch}`, max: r.int(1, 3), resets: [], to: r.pick(earlier), exhausted: 'halt' } };
      }
      if (shape === 'go') {
        changes.push({ where, to: 'go' });
        return { go: { skip: [] } };
      }
      changes.push({ where, to: 'halt' });
      return { halt: true };
    };
    for (const [sKey, s] of Object.entries(wf.steps)) {
      if (s.kind === 'script' || s.kind === 'check') {
        s.pass = rewrite(sKey, 'pass') ?? s.pass;
        s.fail = rewrite(sKey, 'fail') ?? s.fail;
      }
      if (s.kind === 'gate')
        for (const a of s.answers) {
          const had = s.routes[a];
          if (had === undefined) throw new Error(`gate ${wfKey}.${sKey} has no route for "${a}" (the plan was not proven)`);
          s.routes[a] = rewrite(sKey, 'answer', `answer "${a}"`) ?? had;
        }
    }
    // what a try a loop sent back is told (engine/1.11) stays only for a loop still going back to it, as the compiler would write it
    const back = new Set<string>();
    for (const s of Object.values(wf.steps)) {
      const routes = s.kind === 'script' || s.kind === 'check' ? [s.pass, s.fail] : s.kind === 'gate' ? Object.values(s.routes) : [];
      for (const x of routes) if ('loop' in x) back.add(`${x.loop.to}|${x.loop.key}`);
    }
    for (const [sKey, s] of Object.entries(wf.steps)) {
      if (s.kind !== 'agent' || s.brief.again === undefined) continue;
      const kept = Object.entries(s.brief.again).filter(([key]) => back.has(`${sKey}|${key}`));
      if (kept.length) s.brief.again = Object.fromEntries(kept);
      else delete s.brief.again;
    }
  }
  const proven = checkRunPlan(next, root);
  if (!proven.ok) throw new Error(`a route variant broke the plan contract (${changes.map((c) => `${c.where} → ${c.to}`).join(', ')}): ${proven.error.message}`);
  return { plan: proven.value, changes };
}
