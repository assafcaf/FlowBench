/**
 * The run plan (docs/engine.md): what the app's engine walks. Golden for the pad-like fixture
 * (fixtures/pad-like/runplan.json; `UPDATE_GOLDEN=1` rewrites it), plus the shapes the engine leans on.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { RUN_PLAN_FORMAT, compile, runPlan, type PlanStep, type RunPlan } from '../../src/index.js';
import { COMPILER_VERSION, KIT_STUB, forTargets } from '../kit-stub.js';
import { checkRunPlan, type RunPlanContract } from '@flowbench/contracts';
import { must } from '../../src/fault.js';

const FIXTURE = fileURLToPath(new URL('../../../../fixtures/pad-like/', import.meta.url));
const SRC = JSON.parse(readFileSync(join(FIXTURE, 'workflow.json'), 'utf8')) as unknown;
const GOLDEN = join(FIXTURE, 'runplan.json');

const planOf = (src: unknown): RunPlan => {
  const r = runPlan(src);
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
    const steps = must(planOf(STRESS).workflows['main'], 'planOf(STRESS).workflows[\'main\']').steps;
    const plan = steps['plan'] as Extract<PlanStep, { kind: 'agent' }>;
    expect(plan.brief.params).toEqual([{ name: 'fruit_dir' }]);
    expect(plan.brief.text).toContain('under `{param:fruit_dir}/`');
    expect(plan.brief.text).not.toContain('``');
    expect(plan.brief.checks).toEqual([{ name: 'list-lint', script: 'list-lint', args: ['.work/runs/{run}/tasks.md'] }]);
    // a note-only output is written only when there is something to say: never required
    expect(plan.brief.outputs).toEqual(['.work/runs/{run}/tasks.md']);
    // after a fan-out: the next step reads every item's file, an item its own
    const review = steps['review'] as Extract<PlanStep, { kind: 'agent' }>;
    expect(review.brief.text).toContain('`.work/runs/{run}/changes/*.diff` (one per item)');
    const write = steps['write'] as Extract<PlanStep, { kind: 'agent' }>;
    expect(write.brief.text).not.toContain('*');
  });

  it('every agent file carries its definition only: no platform protocol, whichever target', () => {
    for (const targets of [['claude'], ['codex'], ['pi']] as const) {
      const r = compile(forTargets(SRC, targets), { kit: KIT_STUB, compilerVersion: COMPILER_VERSION, targets: [...targets] });
      if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
      const agents = must(r.tree, 'r.tree').files.filter((f) => /^payload\/(claude\/agents|flowbench\/agents)\//.test(f.path));
      expect(agents.length).toBeGreaterThan(2);
      for (const f of agents) expect(f.content, f.path).not.toMatch(PROTOCOL);
    }
  });

  it('a setting an agent, its rules or its skills name stays where the workflow wrote it, for the engine to fill: no words of ours', () => {
    const src = structuredClone(SRC) as { params: Array<Record<string, unknown>>; library: { agents: Array<{ name: string; system: string }>; rules: Array<{ name: string; text: string }>; skills: Array<{ name: string; instructions: string }> } };
    src.params.push({ name: 'tracker_key', description: 'The tracker project', scope: 'target', optional: true });
    must(src.library.agents.find((a) => a.name === 'planner'), 'planner').system += '\n\nPlans are for the {{tracker_key}} project.';
    must(src.library.skills.find((k) => k.name === 'write-plan'), 'write-plan').instructions += '\n\nTasks pass `{{test_command}}`.';
    must(src.library.rules.find((r) => r.name === 'tests-first'), 'tests-first').text += ' Run {{test_command}} first.';
    const files = new Map<string, string>();
    for (const targets of [['claude'], ['codex'], ['pi']] as const) {
      const r = compile(forTargets(src, targets), { kit: KIT_STUB, compilerVersion: COMPILER_VERSION, targets: [...targets] });
      if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
      for (const f of must(r.tree, 'r.tree').files) if (f.target) files.set(f.target, f.content);
      const defs = must(r.tree, 'r.tree').files.filter((f) => /^payload\/(claude\/agents|claude\/skills|agents\/skills|flowbench\/agents|flowbench\/rules)\//.test(f.path));
      for (const f of defs) expect(f.content, f.path).not.toMatch(PROTOCOL);
    }
    // the placeholder sits exactly where the author wrote {{name}}, and nothing is added around it
    expect(files.get('.claude/agents/planner.md')).toContain('Plans are for the {param:tracker_key} project.');
    expect(files.get('.claude/agents/planner.md')).not.toMatch(/differs per repository|tracker_key`/);
    expect(files.get('.claude/skills/write-plan/SKILL.md')).toContain('Tasks pass `{param:test_command}`.');
    expect(files.get('.flowbench/rules/tests-first.md')).toContain('Run {param:test_command} first.');
    const p = planOf(src);
    const c = checkRunPlan(p, p.entries[0]?.workflow ?? '');
    expect(c.ok ? '' : c.error.message).toBe('');
    const agents = Object.values(p.workflows).flatMap((w) => Object.values(w.steps)).filter((x): x is Extract<PlanStep, { kind: 'agent' }> => x.kind === 'agent');
    const plan = must(agents.find((x) => x.agent === 'planner'), 'plan');
    // the brief is unchanged: the values go into the files, and the brief only declares them
    const before = must(planOf(SRC).workflows['ship'], 'ship').steps['plan'] as typeof plan;
    expect(plan.brief.text).toBe(before.brief.text);
    expect(plan.brief.params).toEqual(expect.arrayContaining([{ name: 'tracker_key', optional: true }, { name: 'test_command' }]));
    expect(plan.fills).toEqual(['.agents/skills/write-plan/SKILL.md', '.claude/agents/planner.md', '.claude/skills/write-plan/SKILL.md', '.flowbench/agents/planner.md']);
    // every file named is one some target emits
    for (const f of plan.fills ?? []) expect(files.has(f), f).toBe(true);
    const owner = must(agents.find((x) => x.agent === 'owner'), 'owner');
    expect(owner.fills).toEqual(['.claude/agents/owner.md', '.flowbench/agents/owner.md', '.flowbench/rules/tests-first.md']);
    // a step whose agent names no setting fills nothing
    expect(must(agents.find((x) => x.agent === 'spec-writer'), 'spec').fills).toBeUndefined();
  });

  it('adds no tools of its own: an agent gets the tools its definition gives', () => {
    const MINI = JSON.parse(readFileSync(join(FIXTURE, '../../examples/dogfood/mini.workflow.json'), 'utf8')) as unknown;
    const r = compile(MINI, { kit: KIT_STUB, compilerVersion: COMPILER_VERSION });
    if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
    expect(must(must(must(r.tree, 'r.tree').files.find((f) => /payload\/claude\/agents\/[^/]*writer\.md$/.test(f.path)), 'r.tree.files.find((f) => /payload\\/claude\\/agents\\/[^/]*writer\\.md$/.test(f.p...').content.match(/^tools: (.*)$/m), 'r.tree.files.find((f) => /payload\\/claude\\/agents\\/[^/]*writer\\.md$/.test(f.p...')[1]).toBe('Read, Write');
  });
});

/** Every example the engine's tests run: its plan is a golden file next to it, which the engine reads (it never imports the compiler). */
const EXAMPLES = ['stress', 'copies', 'feature', 'mini'].map((n) => ({ src: fileURLToPath(new URL(`../../../../examples/dogfood/${n}.workflow.json`, import.meta.url)), golden: fileURLToPath(new URL(`../../../../examples/dogfood/${n}.runplan.json`, import.meta.url)) }));

// the compiler's plan type and the engine's contract are one type: either drifting fails to compile
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
/** The plan as its zod schema types it: an optional field may also hold `undefined` (exactOptionalPropertyTypes). */
type Loose<T> = T extends readonly (infer U)[] ? Array<Loose<U>> : T extends object ? { [K in keyof T]: Loose<T[K]> | (undefined extends T[K] ? undefined : never) } : T;
const sameType: Same<Loose<RunPlan>, RunPlanContract> = true;

describe('runPlan and the engine\'s contract', () => {
  it('the compiler\'s plan type is the contract\'s', () => {
    expect(sameType).toBe(true);
  });

  for (const ex of [{ src: join(FIXTURE, 'workflow.json'), golden: GOLDEN }, ...EXAMPLES])
    it(`${ex.src.split('/').slice(-2).join('/')}: its plan passes the contract and matches its golden`, () => {
      const plan = planOf(JSON.parse(readFileSync(ex.src, 'utf8')));
      const root = plan.entries[0]?.workflow ?? '';
      const c = checkRunPlan(plan, root);
      expect(c.ok ? '' : c.error.message).toBe('');
      const text = `${JSON.stringify(plan, null, 2)}\n`;
      if (process.env['UPDATE_GOLDEN'] === '1' || !existsSync(ex.golden)) writeFileSync(ex.golden, text);
      expect(text).toBe(readFileSync(ex.golden, 'utf8'));
    });
});

describe('runPlan', () => {
  it('matches the golden for the pad-like fixture', () => {
    const text = `${JSON.stringify(planOf(SRC), null, 2)}\n`;
    if (process.env['UPDATE_GOLDEN'] === '1' || !existsSync(GOLDEN)) writeFileSync(GOLDEN, text);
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
      for (const [id, s] of Object.entries<PlanStep>(w.steps)) {
        expect(s.key).toBe(`${w.id}.${id}`);
        expect(['trigger', 'agent', 'script', 'check', 'gate', 'workflow', 'end']).toContain(s.kind);
      }
    }
  });

  it('routes every gate answer and every loop to a step of its own workflow', () => {
    const p = planOf(SRC);
    let loops = 0;
    for (const w of Object.values(p.workflows))
      for (const s of Object.values<PlanStep>(w.steps)) {
        if (s.kind !== 'gate') continue;
        expect(Object.keys(s.routes).sort()).toEqual([...s.answers].sort());
        for (const r of Object.values(s.routes))
          if ('loop' in r) {
            loops++;
            expect(w.steps[r.loop.to]).toBeDefined();
            expect(r.loop.max).toBeGreaterThan(0);
            expect(r.loop.resets).toContain(must(w.steps[r.loop.to], 'w.steps[r.loop.to]').key);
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
