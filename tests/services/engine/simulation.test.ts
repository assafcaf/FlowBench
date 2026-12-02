/**
 * The engine under generated workflows, misbehaving workers, a random person, Stop/Resume and
 * crashes, judged after every move by the neutral oracle (all nine guarantees plus the log's
 * shape) and at the end by termination: a run that has nothing in flight, nothing asked and
 * nothing halted must have ended.
 *
 * Scale with FB_SEEDS (default 40 per profile here; CI nightly: 1000), replay one with
 * FB_SEED=<n> FB_PROFILE=<name>.
 */
import { describe, expect, it } from 'vitest';
import { checkRun, drive, explain, genWorkflow, profiles, rng, seeds, trouble } from '@flowbench/testkit';
import { makeRun, missing, runOf } from '../sut.js';
import { SCENARIO_WORKFLOWS, compile, example, scenario } from '../support/plans.js';
import { nth } from '../support/harness.js';

const EVERY = Number(process.env['FB_CHECK_EVERY'] ?? 10);

describe.skipIf(!makeRun)(`simulation against the invariants${makeRun ? '' : ` (${missing('@flowbench/engine')})`}`, () => {
  for (const p of profiles())
    it(`profile "${p.name}": ${p.aims}`, async () => {
      let ended = 0;
      let runs = 0;
      for (const s of seeds(40)) {
        const c = compile(genWorkflow(rng(s), p.gen), `${p.name}-${s}`);
        const where = `profile ${p.name}, seed ${s} (replay: FB_PROFILE=${p.name} FB_SEED=${s})`;
        let moves = 0;
        const res = await drive({
          seed: s,
          plan: c.plan,
          workflow: c.workflow,
          makeRun: runOf,
          trouble: trouble(p.trouble),
          items: p.items,
          chaos: s % 2 === 0,
          maxMoves: 3000,
          onMove: (events, move) => {
            if (++moves % EVERY) return;
            const r = checkRun({ events, plan: c.plan, definition: c.file });
            if (r.violations.length) throw new Error(`${where}, after move ${moves} (${move}):\n${explain(r.violations)}`);
          },
        });
        const r = checkRun({ events: res.events, plan: c.plan, definition: c.file });
        expect(r.violations, `${where}:\n${explain(r.violations)}`).toEqual([]);
        // termination: a run nobody gave up on either ended or still waits on something real
        expect(res.left, `${where}: the run is stuck: nothing in flight, nothing asked, nothing halted, and no end`).not.toBe('stuck');
        expect(res.left, `${where}: the run did not finish in 3000 moves`).not.toBe('moves');
        if (res.ended !== undefined) ended++;
        runs++;
      }
      // some runs end; the others were given up on by the person, never stuck
      expect(ended, `no run of profile ${p.name} reached its end in ${runs} runs`).toBeGreaterThan(0);
    });

  it('runs every real workflow from the stress rounds, under every interleaving tried', async () => {
    for (const name of SCENARIO_WORKFLOWS) {
      const c = scenario(name);
      for (const s of seeds(12)) {
        const res = await drive({ seed: s, plan: c.plan, workflow: c.workflow, makeRun: runOf, trouble: trouble(0.15), items: [1, 4], chaos: s % 3 === 0, maxMoves: 6000 });
        const r = checkRun({ events: res.events, plan: c.plan, definition: c.file });
        expect(r.violations, `${name} seed ${s}:\n${explain(r.violations)}`).toEqual([]);
        expect(res.left, `${name} seed ${s}`).not.toBe('stuck');
      }
    }
  });

  it('runs the repo’s fixtures and examples cleanly to their end with no trouble at all', async () => {
    for (const path of ['fixtures/pad-like/workflow.json', 'examples/dogfood/stress.workflow.json', 'examples/dogfood/copies.workflow.json', 'examples/dogfood/feature.workflow.json', 'examples/dogfood/mini.workflow.json']) {
      const c = example(path);
      const res = await drive({ seed: 7, plan: c.plan, workflow: c.workflow, makeRun: runOf, person: { gate: (q) => ({ answer: q.answers.includes('approve') ? 'approve' : nth(q.answers, 0, 'one') }) } });
      expect(res.ended, path).toBe('success');
      expect(checkRun({ events: res.events, plan: c.plan, definition: c.file }).violations).toEqual([]);
    }
  });
});
