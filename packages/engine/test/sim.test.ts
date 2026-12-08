import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkRunPlan, type RunPlanContract } from '@flowbench/contracts';
import { generate } from './gen.js';
import { simulate } from './sim.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');

/** A compiled plan, from its golden file (@flowbench/core keeps each equal to what the compiler makes), proven by the contract. */
function planOf(path: string): { plan: RunPlanContract; workflow: string } {
  const raw: unknown = JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
  const entries = (raw as { entries?: Array<{ workflow?: unknown }> }).entries;
  const workflow = entries?.[0]?.workflow;
  if (typeof workflow !== 'string') throw new Error(`${path} names no workflow to start`);
  const c = checkRunPlan(raw, workflow);
  if (!c.ok) throw new Error(`${path}: ${c.error.message}`);
  return { plan: c.value, workflow };
}

const FIXTURES = ['fixtures/pad-like/runplan.json', 'examples/dogfood/stress.runplan.json', 'examples/dogfood/copies.runplan.json', 'examples/dogfood/feature.runplan.json', 'examples/dogfood/mini.runplan.json'];

describe('the engine against its invariants (simulator)', () => {
  for (const f of FIXTURES)
    it(`runs ${f} to an end or a halt, under every interleaving tried`, async () => {
      const { plan, workflow } = planOf(f);
      for (let seed = 1; seed <= 60; seed++) {
        const res = await simulate({ seed, plan, workflow, chaos: seed % 2 === 0 }).catch((e: unknown) => {
          throw new Error(`${f} seed ${String(seed)}: ${e instanceof Error ? e.message : String(e)}`);
        });
        expect(res.ended ?? res.left).toBeTruthy();
      }
    }, 60_000);

  it('runs a clean run of each fixture to its end', async () => {
    for (const f of FIXTURES) {
      const { plan, workflow } = planOf(f);
      const res = await simulate({ seed: 7, plan, workflow, trouble: 0 });
      expect(res.ended, f).toBeDefined();
    }
  }, 60_000);

  it('holds on generated workflows', async () => {
    let ended = 0;
    let runHalts = 0;
    for (let seed = 1; seed <= 500; seed++) {
      const plan = generate(seed);
      const res = await simulate({ seed, plan, workflow: 'main', chaos: seed % 2 === 0 }).catch((e: unknown) => {
        throw new Error(`generated seed ${String(seed)}: ${e instanceof Error ? e.message : String(e)}`);
      });
      if (res.ended) ended++;
      // I16 for the run itself is tried: some end readings fail and halt the run (FLOW-130)
      if (res.events.some((e) => e.type === 'RunHalted')) runHalts++;
    }
    expect(ended).toBeGreaterThan(400);
    expect(runHalts).toBeGreaterThan(0);
  }, 120_000);
});
