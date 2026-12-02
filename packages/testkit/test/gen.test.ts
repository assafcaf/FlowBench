import { describe, expect, it } from 'vitest';
import { compiler } from '../src/compile.js';
import { PROFILES } from '../src/gen/profiles.js';
import { genWorkflow, shapeOf } from '../src/gen/workflow.js';
import { rng, seeds } from '../src/rng.js';

const compile = await compiler();
/** The validator's errors for a file: none means the compiler made a plan (it compiles only error-free files). */
const errors = (f: unknown): string[] => {
  const r = compile(f);
  return r.ok ? [] : r.diagnostics.filter((d) => d.level === 'error').map((d) => d.message);
};

describe('workflow generator', () => {
  it('replays the same file from the same seed', () => {
    expect(JSON.stringify(genWorkflow(rng(42), { depth: 2 }))).toBe(JSON.stringify(genWorkflow(rng(42), { depth: 2 })));
    expect(JSON.stringify(genWorkflow(rng(42)))).not.toBe(JSON.stringify(genWorkflow(rng(43))));
  });

  it('makes files the validator accepts and the compiler turns into a run plan, over many seeds', () => {
    for (const s of seeds(200)) {
      const f = genWorkflow(rng(s), { depth: 2 });
      const e = errors(f);
      expect(e, `seed ${String(s)}: ${e.join('; ')}`).toEqual([]);
      expect(compile(f).ok, `seed ${String(s)} did not compile`).toBe(true);
    }
  });

  for (const p of PROFILES)
    it(`profile "${p.name}" makes valid files that have what it aims at`, () => {
      const total = { loops: 0, dispatches: 0, workflows: 0, steps: 0, maxFanOut: 0 };
      for (const s of seeds(25)) {
        const f = genWorkflow(rng(s), p.gen);
        const e = errors(f);
        expect(e, `${p.name} seed ${String(s)}: ${e.join('; ')}`).toEqual([]);
        expect(compile(f).ok, `${p.name} seed ${String(s)} did not compile`).toBe(true);
        const sh = shapeOf(f);
        total.loops += sh.loops;
        total.dispatches += sh.dispatches;
        total.workflows += sh.workflows;
        total.steps += sh.steps;
        total.maxFanOut = Math.max(total.maxFanOut, sh.maxFanOut);
      }
      if (p.name === 'wide') expect(total.dispatches).toBeGreaterThan(25);
      if (p.name === 'deep') expect(total.workflows).toBeGreaterThan(50);
      if (p.name === 'loopy') expect(total.loops).toBeGreaterThan(75);
      if (p.name === 'long') expect(total.steps / 25).toBeGreaterThan(30);
    });

  it('covers every segment kind across seeds', () => {
    const kinds = new Set<string>();
    const conns = new Set<string>();
    for (const s of seeds(100)) {
      const f = genWorkflow(rng(s), { depth: 2 });
      for (const w of f.workflows) {
        for (const st of w.steps) kinds.add(st.kind);
        for (const c of w.connections) conns.add(c.kind === 'dispatch' ? `dispatch:${c.forEach ? 'each' : 'one'}:${c.join}` : c.kind);
      }
    }
    expect([...kinds].sort()).toEqual(['agent', 'check', 'end', 'gate', 'script', 'trigger', 'workflow']);
    expect(conns).toContain('loop');
    expect(conns).toContain('dispatch:each:all');
    expect(conns).toContain('dispatch:each:first');
  });

  it('keeps ids as slugs even with wild names, and puts the wild text where people read it', () => {
    const f = genWorkflow(rng(3), { wildNames: true, taskBytes: 2000, segments: [3, 3] });
    for (const w of f.workflows) for (const s of w.steps) expect(s.id).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(JSON.stringify(f)).toMatch(/[^\t\n\r -~]/);
    expect(errors(f)).toEqual([]);
  });
});
