import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runPlan, type PlanStep, type PlanWf, type RunPlan } from '@flowbench/core';
import { rng, simulate } from './sim.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');

function planOf(path: string): { plan: RunPlan; workflow: string } {
  const r = runPlan(JSON.parse(readFileSync(join(ROOT, path), 'utf8')));
  if (!r.ok) throw new Error(`${path}: ${JSON.stringify(r.diagnostics.slice(0, 2))}`);
  const root = r.plan.entries[0]?.workflow ?? Object.values(r.plan.workflows).find((w) => w.isRoot)!.id;
  return { plan: r.plan, workflow: root };
}

const FIXTURES = ['fixtures/pad-like/workflow.json', 'examples/dogfood/stress.workflow.json', 'examples/dogfood/copies.workflow.json', 'examples/dogfood/feature.workflow.json', 'examples/dogfood/mini.workflow.json'];

/** A random plan: stages of agents (some per item, some in worktrees), checks and gates that loop back, nested workflows in place or as copies. */
export function generate(seed: number): RunPlan {
  const r = rng(seed);
  const n = (a: number, b: number) => a + Math.floor(r() * (b - a + 1));
  const workflows: Record<string, PlanWf> = {};
  const make = (id: string, depth: number): void => {
    const steps: Record<string, PlanStep> = {};
    const stages: string[][] = [['start']];
    steps.start = { id: 'start', key: `${id}.start`, name: 'Start', kind: 'trigger' };
    const order: string[] = [];
    const count = n(2, depth ? 3 : 5);
    for (let i = 0; i < count; i++) {
      const sid = `s${i}`;
      const key = `${id}.${sid}`;
      const x = r();
      const earlier = order.filter((o) => steps[o]!.kind === 'agent');
      const loopTo = earlier.length ? earlier[Math.floor(r() * earlier.length)]! : undefined;
      const resets = loopTo ? order.slice(order.indexOf(loopTo)).map((o) => `${id}.${o}`) : [];
      const lp = loopTo ? { loop: { key: `${id}.l${i}`, max: n(1, 2), resets, to: loopTo, exhausted: 'halt' as const } } : { go: { skip: [] } };
      if (x < 0.45 || !order.length) {
        const items = r() < 0.3 ? { list: `.work/runs/{run}/${sid}.list`, max: n(1, 3), first: r() < 0.2 } : undefined;
        steps[sid] = {
          id: sid,
          key,
          name: `Agent ${sid}`,
          kind: 'agent',
          agent: `a-${sid}`,
          me: sid,
          canAsk: r() < 0.3,
          worktree: r() < 0.3,
          commit: r() < 0.3,
          ...(items ? { items } : {}),
          brief: { text: `Do ${sid} for {run} item {item}.`, outputs: [`.work/runs/{run}/${id}-{copy}-${sid}-{item}.md`], checks: r() < 0.3 ? [{ name: 'lint', script: 'lint', args: [] }] : [], params: [] },
          talksTo: [],
        };
      } else if (x < 0.6) {
        steps[sid] = { id: sid, key, name: `Check ${sid}`, kind: 'check', script: 'verify', args: [], tries: [], pass: { go: { skip: [] } }, fail: lp };
      } else if (x < 0.75) {
        steps[sid] = { id: sid, key, name: `Gate ${sid}`, kind: 'gate', question: 'Good?', answers: ['approve', 'reject'], commentOn: ['reject'], show: [], routes: { approve: { go: { skip: [] } }, reject: lp } };
      } else if (x < 0.85) {
        steps[sid] = { id: sid, key, name: `Script ${sid}`, kind: 'script', script: 'build', args: [], tries: [], pass: { go: { skip: [] } }, fail: { halt: true } };
      } else if (depth < 2) {
        const child = `${id}-w${i}`;
        make(child, depth + 1);
        const copies = r() < 0.6 ? { runner: 'r', me: sid, skill: child, max: n(1, 3), first: false, gather: [], ...(r() < 0.6 ? { items: { list: `.work/runs/{run}/${child}.list`, max: n(1, 3), first: false } } : {}) } : undefined;
        steps[sid] = { id: sid, key, name: `Flow ${sid}`, kind: 'workflow', workflow: child, copyIn: [], ...(copies ? { copies } : {}) };
      } else {
        steps[sid] = { id: sid, key, name: `Script ${sid}`, kind: 'script', script: 'build', args: [], tries: [], pass: { go: { skip: [] } }, fail: { halt: true } };
      }
      order.push(sid);
      // sometimes two steps share a stage (they work side by side)
      if (stages.length > 1 && r() < 0.25 && steps[sid]!.kind === 'agent') stages.at(-1)!.push(sid);
      else stages.push([sid]);
    }
    steps.end = { id: 'end', key: `${id}.end`, name: 'End', kind: 'end', result: 'success' };
    stages.push(['end']);
    workflows[id] = { id, name: id, stages, steps, isRoot: depth === 0 };
  };
  make('main', 0);
  return { format: 'flowbench.runplan/v1', workflows, entries: [{ command: 'go', workflow: 'main', trigger: 'start' }] };
}

describe('the engine against its invariants (simulator)', () => {
  for (const f of FIXTURES)
    it(`runs ${f} to an end or a halt, under every interleaving tried`, async () => {
      const { plan, workflow } = planOf(f);
      for (let seed = 1; seed <= 25; seed++) {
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
    for (let seed = 1; seed <= 150; seed++) {
      const plan = generate(seed);
      const res = await simulate({ seed, plan, workflow: 'main', chaos: seed % 3 === 0 }).catch((e: Error) => {
        throw new Error(`generated seed ${seed}: ${e.message}`);
      });
      if (res.ended) ended++;
    }
    expect(ended).toBeGreaterThan(50);
  }, 120_000);
});
