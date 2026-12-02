import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runPlan, type RunPlan } from '@flowbench/core';
import { generate } from './gen.js';
import { simulate } from './sim.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');

function planOf(path: string): { plan: RunPlan; workflow: string } {
  const r = runPlan(JSON.parse(readFileSync(join(ROOT, path), 'utf8')));
  if (!r.ok) throw new Error(`${path}: ${JSON.stringify(r.diagnostics.slice(0, 2))}`);
  const root = r.plan.entries[0]?.workflow ?? Object.values(r.plan.workflows).find((w) => w.isRoot)!.id;
  return { plan: r.plan, workflow: root };
}

const FIXTURES = ['fixtures/pad-like/workflow.json', 'examples/dogfood/stress.workflow.json', 'examples/dogfood/copies.workflow.json', 'examples/dogfood/feature.workflow.json', 'examples/dogfood/mini.workflow.json'];

describe('the engine against its invariants (simulator)', () => {
  for (const f of FIXTURES)
    it(`runs ${f} to an end or a halt, under every interleaving tried`, async () => {
      const { plan, workflow } = planOf(f);
      for (let seed = 1; seed <= 60; seed++) {
        const res = await simulate({ seed, plan, workflow, chaos: seed % 2 === 0 }).catch((e: Error) => {
          throw new Error(`${f} seed ${seed}: ${e.message}`);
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
    for (let seed = 1; seed <= 500; seed++) {
      const plan = generate(seed);
      const res = await simulate({ seed, plan, workflow: 'main', chaos: seed % 2 === 0 }).catch((e: Error) => {
        throw new Error(`generated seed ${seed}: ${e.message}`);
      });
      if (res.ended) ended++;
    }
    expect(ended).toBeGreaterThan(400);
  }, 120_000);
});
