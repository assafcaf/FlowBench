/**
 * The run plan (docs/engine.md): what the app's engine walks. Golden for the pad-like fixture
 * (fixtures/pad-like/runplan.json; `UPDATE_GOLDEN=1` rewrites it), plus the shapes the engine leans on.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { RUN_PLAN_FORMAT, runPlan, type PlanStep, type RunPlan } from '../../src/index.js';

const FIXTURE = fileURLToPath(new URL('../../../../fixtures/pad-like/', import.meta.url));
const SRC = JSON.parse(readFileSync(join(FIXTURE, 'workflow.json'), 'utf8')) as unknown;
const GOLDEN = join(FIXTURE, 'runplan.json');

const planOf = (src: unknown): RunPlan => {
  const r = runPlan(src, { jobRoot: '/repo' });
  if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
  return r.plan;
};

describe('runPlan', () => {
  it('matches the golden for the pad-like fixture', () => {
    const text = `${JSON.stringify(planOf(SRC), null, 2)}\n`;
    if (process.env.UPDATE_GOLDEN === '1' || !existsSync(GOLDEN)) writeFileSync(GOLDEN, text);
    expect(text).toBe(readFileSync(GOLDEN, 'utf8'));
  });

  it('gives every workflow its stages in order, the root first, and every step a key and a kind', () => {
    const p = planOf(SRC);
    expect(p.format).toBe(RUN_PLAN_FORMAT);
    const roots = Object.values(p.workflows).filter((w) => w.isRoot);
    expect(roots).toHaveLength(1);
    for (const w of Object.values(p.workflows)) {
      const listed = w.stages.flat();
      expect(new Set(listed)).toEqual(new Set(Object.keys(w.steps)));
      for (const [id, s] of Object.entries(w.steps) as Array<[string, PlanStep]>) {
        expect(s.key).toBe(`${w.id}.${id}`);
        expect(['trigger', 'agent', 'script', 'check', 'gate', 'workflow', 'end']).toContain(s.kind);
      }
    }
  });

  it('routes every gate answer and every loop to a step of its own workflow', () => {
    const p = planOf(SRC);
    let loops = 0;
    for (const w of Object.values(p.workflows))
      for (const s of Object.values(w.steps) as PlanStep[]) {
        if (s.kind !== 'gate') continue;
        expect(Object.keys(s.routes).sort()).toEqual([...s.answers].sort());
        for (const r of Object.values(s.routes))
          if ('loop' in r) {
            loops++;
            expect(w.steps[r.loop.to]).toBeDefined();
            expect(r.loop.max).toBeGreaterThan(0);
            expect(r.loop.resets).toContain(w.steps[r.loop.to]!.key);
          }
      }
    expect(loops).toBeGreaterThan(0);
  });

  it('refuses a workflow with errors, with its diagnostics', () => {
    const bad = structuredClone(SRC) as { library: { agents: unknown[] } };
    bad.library.agents = [];
    const r = runPlan(bad);
    expect(r.ok).toBe(false);
    expect(r.ok ? [] : r.diagnostics.length).toBeGreaterThan(0);
  });
});
