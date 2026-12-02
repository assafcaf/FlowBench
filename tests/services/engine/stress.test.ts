/**
 * The engine at scale (assaf, 2026-12-02: "mock data that stresses the system"): very long lists
 * under small limits, very long chains, many runs at once, and folding a long log. Correctness is
 * judged by the same oracle as everywhere. Nothing here measures time (R8): a test that hangs fails by
 * the net below, and speed is a benchmark's question (engine thread, `npm run bench`), not a test's.
 * The move limits are the fake world's, so a run that never ends is reported as stuck, not waited on.
 */
import { checkRunPlan } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { checkRun, drive, explain, genWorkflow, MemLog, profile, rng, trouble } from '@flowbench/testkit';
import type { MakeRun } from '@flowbench/testkit';
import { engine, engineErrors, makeRun, missing, runOf } from '../sut.js';
import { compile, ofType, scenario } from '../support/plans.js';

/** A safety net for a hang, never a measure of speed. */
const NET = 600_000;

describe.skipIf(!makeRun)(`the engine at scale${makeRun ? '' : ` (${missing('@flowbench/engine')})`}`, () => {
  const M: MakeRun = (id, d) => {
    if (!makeRun) throw new Error('no engine bound');
    return makeRun(id, d);
  };

  it('a list of 200 items under the plan’s limit: the limit holds at every moment, every item runs once, and the run ends', async () => {
    const c = scenario('copies');
    const res = await drive({ seed: 200, plan: c.plan, workflow: c.workflow, makeRun: M, items: [200, 200], maxMoves: 60_000, person: { gate: (q) => ({ answer: q.answers.includes('approve') ? 'approve' : (q.answers[0] ?? 'approve') }) } });
    const r = checkRun({ events: res.events, plan: c.plan, definition: c.file });
    expect(r.violations, explain(r.violations)).toEqual([]);
    expect(res.ended).toBe('success');
    const copies = ofType(res.events, 'ScopeOpened').filter((e) => e.copy !== undefined);
    expect(copies.length, 'one copy per item').toBe(200);
    expect(new Set(copies.map((e) => e.scope)).size, 'no item opened twice').toBe(200);
  }, NET);

  for (const seed of [1, 2, 3])
    it(`generated "wide" workflow with 60-100 items per list under trouble (seed ${String(seed)}): every limit holds`, async () => {
      const p = profile('wide');
      const c = compile(genWorkflow(rng(seed), p.gen), `wide-big-${String(seed)}`);
      const res = await drive({ seed, plan: c.plan, workflow: c.workflow, makeRun: M, items: [60, 100], trouble: trouble(0.05), maxMoves: 80_000 });
      const r = checkRun({ events: res.events, plan: c.plan, definition: c.file });
      expect(r.violations, `seed ${String(seed)}:\n${explain(r.violations)}`).toEqual([]);
      expect(res.left).not.toBe('stuck');
    }, NET);

  it('a chain of 40 steps with retries and loops ends, and its log stays readable by every reader', async () => {
    const p = profile('long');
    const c = compile(genWorkflow(rng(40), { ...p.gen, segments: [40, 40] }), 'long-40');
    const res = await drive({ seed: 40, plan: c.plan, workflow: c.workflow, makeRun: M, trouble: trouble(0.05), maxMoves: 40_000, person: { retry: 1, maxRetries: 500 } });
    const r = checkRun({ events: res.events, plan: c.plan, definition: c.file });
    expect(r.violations, explain(r.violations)).toEqual([]);
    expect(res.left).not.toBe('stuck');
  }, NET);

  it('20 runs at once on one store stay apart: each log is its own, gap-free, and keeps every guarantee', async () => {
    const shared = new MemLog();
    const names = ['mini', 'copies', 'stress', 'feature-lab-v8'] as const;
    const runs = await Promise.all(
      Array.from({ length: 20 }, async (_, i) => {
        const c = scenario(names[i % names.length] ?? 'mini');
        const res = await drive({ seed: 1000 + i, runId: `many-${String(i)}`, plan: c.plan, workflow: c.workflow, makeRun: (id, d) => M(id, { ...d, log: shared }), trouble: trouble(0.1), items: [2, 5], maxMoves: 8000 });
        return { c, i, res };
      }),
    );
    for (const { c, i } of runs) {
      const evs = shared.runs.get(`many-${String(i)}`) ?? [];
      evs.forEach((e, k) => { expect(e.seq, `run ${String(i)}`).toBe(k + 1); });
      const r = checkRun({ events: evs, plan: c.plan, definition: c.file });
      expect(r.violations, `run ${String(i)}:\n${explain(r.violations)}`).toEqual([]);
    }
  }, NET);

  it.skipIf(!engine)('folding a long log gives the state the run itself holds, every time', async () => {
    const c = scenario('copies');
    const res = await drive({ seed: 9, plan: c.plan, workflow: c.workflow, makeRun: M, items: [150, 150], maxMoves: 60_000 });
    expect(res.events.length).toBeGreaterThan(2000);
    const E = engine;
    if (!E) throw new Error('no engine bound');
    const statuses = (events: readonly unknown[]): string[] => [...E.fold(events).insts].map(([k, v]) => `${k}=${v.status}`).sort();
    const once = statuses(res.events);
    expect(statuses(res.events), 'a fold is a pure function of the log').toEqual(once);
    expect(E.fold(res.events).seq, 'the fold read the whole log').toBe(res.events.length);
  }, NET);
});

/**
 * Bounds on what comes from outside (design review F8, 2026-12-02; owners: contracts and engine
 * core). Both fail today and are marked so: when the bound lands they pass, `it.fails` turns red,
 * and the mark comes off.
 */
describe.skipIf(!makeRun)(`bounds on outside input${makeRun ? '' : ` (${missing('@flowbench/engine')})`}`, () => {
  it.fails('F8: a list of 6,000 items is a legitimate input: the run never faults on it (it works, or halts naming a limit)', async () => {
    const c = scenario('copies');
    const res = await drive({ seed: 6000, plan: c.plan, workflow: c.workflow, makeRun: runOf, items: [6000, 6000], maxMoves: 300 });
    expect(engineErrors.splice(0), 'the engine reported a fault').toEqual([]);
    expect(ofType(res.events, 'RunFaulted'), 'faulted on a long list').toEqual([]);
  }, NET);

  it.fails('F8: a plan whose nested workflow runs itself is refused before it starts', () => {
    const c = scenario('copies');
    const plan = structuredClone(c.plan);
    for (const wf of Object.values(plan.workflows)) for (const s of Object.values(wf.steps)) if (s.kind === 'workflow') s.workflow = wf.id;
    expect(checkRunPlan(plan, c.workflow).ok).toBe(false);
  });
});
