/**
 * Every route shape on every branch (design review F2, 2026-12-02). The compiler writes only some
 * shapes, but the engine must keep every guarantee for any plan the contract allows: each script's
 * and check's pass and fail, and each gate answer, may `go`, `loop` or `halt`. The oracle reads every
 * line back through engine/1, so an event the engine writes but could not read again is caught here.
 * The definition is not given to the oracle: the rewritten plan no longer follows it.
 */
import { describe, expect, it } from 'vitest';
import { checkRun, drive, explain, genWorkflow, profile, rng, routeVariants, seeds, trouble, type MakeRun } from '@flowbench/testkit';
import { makeRun, missing, runOf } from '../sut.js';
import { compile, scenario } from '../support/plans.js';

const M: MakeRun = runOf;

/**
 * Known bug F2 (design review 2026-12-02, owner: engine core): a pass route of `halt` writes
 * `Halted` with an empty `why`, which engine/1 refuses, so the log cannot be read back. The sweeps
 * leave that one shape out; the test below fails while the bug is there and starts passing the day
 * it is fixed, which makes `it.fails` fail: then delete this and the `avoid` uses.
 */
const KNOWN_F2 = (branch: string, shape: string): boolean => branch === 'pass' && shape === 'halt';

describe.skipIf(!makeRun)(`every route shape on every branch${makeRun ? '' : ` (${missing('@flowbench/engine')})`}`, () => {
  for (const name of ['mini', 'stress', 'copies', 'feature-lab-v8'])
    it(`${name}: branches rewritten at random keep every guarantee, and the log reads back`, async () => {
      const c = scenario(name);
      for (const s of seeds(12)) {
        const v = routeVariants(c.plan, c.workflow, rng(s), { avoid: KNOWN_F2 });
        const res = await drive({ seed: s, plan: v.plan, workflow: c.workflow, makeRun: M, trouble: trouble(0.2), items: [1, 3], maxMoves: 6000 });
        const r = checkRun({ events: res.events, plan: v.plan });
        const what = `${name} seed ${String(s)} (${v.changes.map((x) => `${x.where} → ${x.to}`).join(', ') || 'no change'})`;
        expect(r.violations, `${what}:\n${explain(r.violations)}`).toEqual([]);
        expect(res.left, what).not.toBe('stuck');
      }
    });

  for (const shape of ['go', 'loop', 'halt'] as const)
    it(`generated workflows with every branch set to ${shape}: every guarantee holds`, async () => {
      for (const s of seeds(15)) {
        const c = compile(genWorkflow(rng(s), profile('loopy').gen), `loopy-${String(s)}`);
        const v = routeVariants(c.plan, c.workflow, rng(s), { p: 1, only: shape, avoid: KNOWN_F2 });
        const res = await drive({ seed: s, plan: v.plan, workflow: c.workflow, makeRun: M, trouble: trouble(0.2), items: [1, 3], maxMoves: 6000 });
        const r = checkRun({ events: res.events, plan: v.plan });
        expect(r.violations, `${shape} seed ${String(s)}:\n${explain(r.violations)}`).toEqual([]);
        expect(res.left, `${shape} seed ${String(s)}`).not.toBe('stuck');
      }
    });

  it.fails('F2: a check whose pass route halts writes a Halted the log can read back', async () => {
    const c = scenario('stress');
    const v = routeVariants(c.plan, c.workflow, rng(9), { p: 1, only: 'halt' });
    const res = await drive({ seed: 9, plan: v.plan, workflow: c.workflow, makeRun: M, items: [1, 1], maxMoves: 2000, person: { retry: 0 } });
    expect(checkRun({ events: res.events, plan: v.plan }).violations.filter((x) => x.invariant === 'log')).toEqual([]);
  });
});
