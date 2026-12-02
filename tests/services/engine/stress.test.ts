/**
 * The engine at scale (assaf, 2026-12-02: "mock data that stresses the system"): very long lists
 * under small limits, very long chains, many runs at once, and the cost of a fold. Correctness is
 * judged by the same oracle as everywhere; time budgets are generous on purpose (a slow machine must
 * not fail them) and can be tightened with FB_STRESS_MS and FB_FOLD_MS.
 */
import { describe, expect, it } from 'vitest';
import { checkRun, drive, explain, genWorkflow, MemLog, profile, rng, trouble } from '@flowbench/testkit';
import { engine, makeRun, missing } from '../sut.js';
import { compile, scenario } from '../support/plans.js';

const BUDGET = Number(process.env.FB_STRESS_MS ?? 120_000);
const FOLD_MS = Number(process.env.FB_FOLD_MS ?? 3_000);

describe.skipIf(!makeRun)(`the engine at scale${makeRun ? '' : ` (${missing('@flowbench/engine')})`}`, () => {
  it('a list of 200 items under the plan’s limit: the limit holds at every moment, every item runs once, and the run ends', async () => {
    const c = scenario('copies');
    const t0 = Date.now();
    const res = await drive({ seed: 200, plan: c.plan, workflow: c.workflow, makeRun: makeRun!, items: [200, 200], maxMoves: 60_000, person: { gate: (q) => ({ answer: q.answers.includes('approve') ? 'approve' : q.answers[0]! }) } });
    expect(Date.now() - t0, 'time for 200 items').toBeLessThan(BUDGET);
    const r = checkRun({ events: res.events, plan: c.plan, definition: c.file });
    expect(r.violations, explain(r.violations)).toEqual([]);
    expect(res.ended).toBe('success');
    const copies = res.events.filter((e) => e.type === 'ScopeOpened' && e.copy);
    expect(copies.length, 'one copy per item').toBe(200);
    expect(new Set(copies.map((e) => e.scope)).size, 'no item opened twice').toBe(200);
  }, BUDGET * 2);

  for (const seed of [1, 2, 3])
    it(`generated "wide" workflow with 60-100 items per list under trouble (seed ${seed}): every limit holds`, async () => {
      const p = profile('wide');
      const c = compile(genWorkflow(rng(seed), p.gen), `wide-big-${seed}`);
      const res = await drive({ seed, plan: c.plan, workflow: c.workflow, makeRun: makeRun!, items: [60, 100], trouble: trouble(0.05), maxMoves: 80_000 });
      const r = checkRun({ events: res.events, plan: c.plan, definition: c.file });
      expect(r.violations, `seed ${seed}:\n${explain(r.violations)}`).toEqual([]);
      expect(res.left).not.toBe('stuck');
    }, BUDGET * 2);

  it('a chain of 40 steps with retries and loops ends, and its log stays readable by every reader', async () => {
    const p = profile('long');
    const c = compile(genWorkflow(rng(40), { ...p.gen, segments: [40, 40] }), 'long-40');
    const res = await drive({ seed: 40, plan: c.plan, workflow: c.workflow, makeRun: makeRun!, trouble: trouble(0.05), maxMoves: 40_000, person: { retry: 1, maxRetries: 500 } });
    const r = checkRun({ events: res.events, plan: c.plan, definition: c.file });
    expect(r.violations, explain(r.violations)).toEqual([]);
    expect(res.left).not.toBe('stuck');
  }, BUDGET * 2);

  it('20 runs at once on one store stay apart: each log is its own, gap-free, and keeps every guarantee', async () => {
    const shared = new MemLog();
    const names = ['mini', 'copies', 'stress', 'feature-lab-v8'] as const;
    const runs = await Promise.all(
      Array.from({ length: 20 }, async (_, i) => {
        const c = scenario(names[i % names.length]!);
        const res = await drive({ seed: 1000 + i, runId: `many-${i}`, plan: c.plan, workflow: c.workflow, makeRun: (id, d) => makeRun!(id, { ...d, log: shared }), trouble: trouble(0.1), items: [2, 5], maxMoves: 8000 });
        return { c, i, res };
      }),
    );
    for (const { c, i } of runs) {
      const evs = shared.runs.get(`many-${i}`) ?? [];
      evs.forEach((e, k) => expect(e.seq, `run ${i}`).toBe(k + 1));
      const r = checkRun({ events: evs, plan: c.plan, definition: c.file });
      expect(r.violations, `run ${i}:\n${explain(r.violations)}`).toEqual([]);
    }
  }, BUDGET * 2);

  it.skipIf(!engine)('folding a long log is fast enough to rebuild a run on every open', async () => {
    const c = scenario('copies');
    const res = await drive({ seed: 9, plan: c.plan, workflow: c.workflow, makeRun: makeRun!, items: [150, 150], maxMoves: 60_000 });
    expect(res.events.length).toBeGreaterThan(2000);
    const t0 = performance.now();
    for (let i = 0; i < 5; i++) engine!.fold(res.events);
    const each = (performance.now() - t0) / 5;
    expect(each, `one fold of ${res.events.length} events took ${each.toFixed(0)} ms`).toBeLessThan(FOLD_MS);
  }, BUDGET * 2);
});
