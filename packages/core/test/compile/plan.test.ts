/**
 * The run plan (docs/engine.md): what the app's engine walks. Golden for the pad-like fixture
 * (fixtures/pad-like/runplan.json; `UPDATE_GOLDEN=1` rewrites it), plus the shapes the engine leans on.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { RUN_PLAN_FORMAT, compile, runPlan, type PlanStep, type RunPlan } from '../../src/index.js';
import { COMPILER_VERSION, KIT_STUB } from '../kit-stub.js';

const FIXTURE = fileURLToPath(new URL('../../../../fixtures/pad-like/', import.meta.url));
const SRC = JSON.parse(readFileSync(join(FIXTURE, 'workflow.json'), 'utf8')) as unknown;
const GOLDEN = join(FIXTURE, 'runplan.json');

const planOf = (src: unknown): RunPlan => {
  const r = runPlan(src, { jobRoot: '/repo' });
  if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
  return r.plan;
};

/** Words of the platform's own run protocol: none may reach an agent the engine runs. */
const PROTOCOL = /REPORT|fb\.sh|\.flowbench\/bin|How you are run|job file|state key|FlowBench/;

describe('no words of our own (docs/engine.md)', () => {
  it('an agent step\'s brief is the workflow\'s words: task, files, done-when, no protocol', () => {
    const p = planOf(SRC);
    const agents = Object.values(p.workflows).flatMap((w) => Object.values(w.steps)).filter((s) => s.kind === 'agent');
    expect(agents.length).toBeGreaterThan(2);
    for (const s of agents) {
      expect(s.brief.text).not.toMatch(PROTOCOL);
      expect(s.brief.outputs.length).toBeGreaterThan(0);
    }
  });

  it('a repository value is left for the engine, in code, never in two code spans', () => {
    const STRESS = JSON.parse(readFileSync(join(FIXTURE, '../../examples/dogfood/stress.workflow.json'), 'utf8')) as unknown;
    const steps = planOf(STRESS).workflows.main!.steps;
    const plan = steps.plan as Extract<PlanStep, { kind: 'agent' }>;
    expect(plan.brief.params).toEqual([{ name: 'fruit_dir' }]);
    expect(plan.brief.text).toContain('under `{param:fruit_dir}/`');
    expect(plan.brief.text).not.toContain('``');
    expect(plan.brief.checks).toEqual([{ name: 'list-lint', script: 'list-lint', args: ['.work/runs/{run}/tasks.md'] }]);
    // a note-only output is written only when there is something to say: never required
    expect(plan.brief.outputs).toEqual(['.work/runs/{run}/tasks.md']);
    // after a fan-out: the next step reads every item's file, an item its own
    const review = steps.review as Extract<PlanStep, { kind: 'agent' }>;
    expect(review.brief.text).toContain('`.work/runs/{run}/changes/*.diff` (one per item)');
    const write = steps.write as Extract<PlanStep, { kind: 'agent' }>;
    expect(write.brief.text).not.toContain('*');
  });

  it('the engine\'s agent files carry the definition only; the dressed ones keep the terminal protocol', () => {
    const files = (engine: boolean) => {
      const r = compile(SRC, { kit: KIT_STUB, compilerVersion: COMPILER_VERSION, ...(engine ? { engine: true } : {}) });
      if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
      return r.tree!.files.filter((f) => /^payload\/claude\/agents\/(?!.*workflow-runner)/.test(f.path));
    };
    const engine = files(true);
    expect(engine.length).toBeGreaterThan(2);
    for (const f of engine) expect(f.content).not.toMatch(PROTOCOL);
    expect(files(false).some((f) => /How you are run/.test(f.content))).toBe(true);
  });

  it('the engine adds no tools of its own: an agent gets the tools its definition gives', () => {
    const MINI = JSON.parse(readFileSync(join(FIXTURE, '../../examples/dogfood/mini.workflow.json'), 'utf8')) as unknown;
    const writer = (engine: boolean) => {
      const r = compile(MINI, { kit: KIT_STUB, compilerVersion: COMPILER_VERSION, ...(engine ? { engine: true } : {}) });
      if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
      return r.tree!.files.find((f) => /payload\/claude\/agents\/[^/]*writer\.md$/.test(f.path))!.content.match(/^tools: (.*)$/m)![1];
    };
    expect(writer(true)).toBe('Read, Write');
    expect(writer(false)).toContain('Bash');
  });
});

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

/** The orchestrator skill is the LLM's copy of the run plan: while both exist they must name the
 *  same steps, stages and loops (keys and tries), on the native and the exec target alike. */
describe('orchestrator prose and runPlan', () => {
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const loopsOf = (v: unknown, out: Array<{ key: string; max: number }> = []): Array<{ key: string; max: number }> => {
    if (Array.isArray(v)) for (const x of v) loopsOf(x, out);
    else if (v && typeof v === 'object')
      for (const [k, x] of Object.entries(v)) {
        if (k === 'loop' && x && typeof x === 'object' && 'key' in x) out.push(x as { key: string; max: number });
        else loopsOf(x, out);
      }
    return out;
  };
  for (const [target, dir] of [['claude', 'payload/claude/skills'], ['codex', 'payload/agents/skills']] as const)
    it(`names every step, stage and loop of the plan (${target})`, () => {
      const plan = planOf(SRC);
      const r = compile(SRC, { kit: KIT_STUB, compilerVersion: COMPILER_VERSION, targets: [target] });
      if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
      let loops = 0;
      for (const w of Object.values(plan.workflows)) {
        const skill = r.manifest!.workflows.find((x) => x.id === w.id)!.skill;
        const text = r.tree!.files.find((f) => f.path === `${dir}/${skill}/SKILL.md`)!.content;
        for (const s of Object.values(w.steps) as PlanStep[]) {
          // a Trigger is named in the start section; every other step has its heading and key
          if (s.kind === 'trigger') expect(text, s.key).toContain(`"${s.name}"`);
          else {
            expect(text, `${s.key} (${s.name})`).toContain(`### ${s.name} · `);
            expect(text, s.key).toContain(`\`${s.key}\``);
          }
        }
        expect(text.match(/^## Stage \d+ · /gm) ?? []).toHaveLength(w.stages.length - 1);
        for (const l of loopsOf(w.steps)) {
          loops++;
          expect(text, l.key).toMatch(new RegExp(`^\\| \`${esc(l.key)}\` \\|.*\\| ${l.max} times \\|`, 'm'));
        }
      }
      expect(loops).toBeGreaterThan(0);
    });
});
