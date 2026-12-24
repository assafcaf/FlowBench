/**
 * The suggested way of working (ADR-0068): a skill in the installable harness only, asked for at
 * install, written from the manifest. `fixtures/pad-like/way-of-working.md` is its golden
 * (`npm run golden:update` rewrites it: this file's name holds "golden").
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { CompileOptions, WorkflowFile } from '@flowbench/schema';
import { compile, looseStep, turnLimitOf } from '../../src/index.js';
import { Model } from '../../src/compile/model.js';
import { COMPILER_VERSION, KIT_STUB, forTargets } from '../kit-stub.js';
import { must } from '../../src/fault.js';

const at = (p: string) => fileURLToPath(new URL(`../../../../fixtures/pad-like/${p}`, import.meta.url));
const SRC = JSON.parse(readFileSync(at('workflow.json'), 'utf8')) as WorkflowFile;
const MULTI = JSON.parse(readFileSync(at('workflow.targets.json'), 'utf8')) as unknown;
const GOLDEN = at('way-of-working.md');
const UPDATE = process.env['UPDATE_GOLDEN'] === '1';
const SKILL = 'payload/claude/skills/way-of-working/SKILL.md';

const build = (src: unknown, o: Partial<CompileOptions> = {}) => {
  const r = compile(src, { kit: KIT_STUB, compilerVersion: COMPILER_VERSION, ...o });
  if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
  return must(r.tree, 'r.tree');
};
const fileOf = (tree: ReturnType<typeof build>, path: string) => tree.files.find((f) => f.path === path)?.content;

describe('the way-of-working skill', () => {
  it('is written from the workflow, as a suggestion only a person loads', () => {
    const skill = must(fileOf(build(SRC, { wayOfWorking: 'skill' }), SKILL), 'skill');
    if (UPDATE) writeFileSync(GOLDEN, skill);
    expect(skill).toBe(readFileSync(GOLDEN, 'utf8'));
    expect(skill).toContain('disable-model-invocation: true');
    expect(skill).not.toMatch(/REPORT|VERDICT|fb\.sh/);
  });

  it('is in the installable harness only: the engine form is the same bytes with the option and without it', () => {
    const engine = build(SRC, { servers: 'engine' });
    const asked = build(SRC, { servers: 'engine', wayOfWorking: 'skill' });
    expect(asked.hash).toBe(engine.hash);
    expect(asked.files.some((f) => f.path.includes('way-of-working'))).toBe(false);
  });

  it('changes nothing when not asked for', () => {
    const plain = build(SRC);
    expect(plain.files.some((f) => f.path.includes('way-of-working'))).toBe(false);
    expect(fileOf(plain, 'README.md')).not.toContain('way-of-working');
    expect(fileOf(build(SRC, { wayOfWorking: 'skill' }), 'README.md')).toContain('`/way-of-working`');
  });

  it('is written once for Claude Code and once for the exec targets', () => {
    const targets = ['claude', 'codex', 'pi'];
    const tree = build(forTargets(MULTI, targets), { targets, wayOfWorking: 'skill' });
    const paths = tree.files.filter((f) => f.path.includes('way-of-working')).map((f) => f.path);
    expect(paths).toEqual(['payload/agents/skills/way-of-working/SKILL.md', 'payload/agents/skills/way-of-working/agents/openai.yaml', SKILL]);
    // Codex reads no disable-model-invocation: it is told in agents/openai.yaml that only a person loads it
    const codex = build(forTargets(MULTI, ['codex']), { targets: ['codex'], wayOfWorking: 'skill' });
    expect(fileOf(codex, 'payload/agents/skills/way-of-working/agents/openai.yaml')).toContain('allow_implicit_invocation: false');
    const pi = build(forTargets(MULTI, ['pi']), { targets: ['pi'], wayOfWorking: 'skill' });
    expect(pi.files.filter((f) => f.path.includes('way-of-working')).map((f) => f.path)).toEqual(['payload/agents/skills/way-of-working/SKILL.md']);
  });

  it('refuses a library skill of the same name, only when the skill is asked for', () => {
    const clash = structuredClone(SRC);
    const k = must(clash.library.skills[0], 'skill');
    const old = k.name;
    k.name = 'way-of-working';
    for (const a of clash.library.agents) if (a.skills) a.skills = a.skills.map((x) => (x === old ? k.name : x));
    for (const w of clash.workflows) for (const s of w.steps) if (s.kind === 'agent' && s.skills) s.skills = s.skills.map((x) => (x === old ? k.name : x));
    const on = compile(clash, { kit: KIT_STUB, compilerVersion: COMPILER_VERSION, wayOfWorking: 'skill' });
    expect(on.ok).toBe(false);
    expect(on.diagnostics.some((d) => d.rule === 'F3' && /the suggested way of working/i.test(d.message))).toBe(true);
    expect(compile(clash, { kit: KIT_STUB, compilerVersion: COMPILER_VERSION }).ok).toBe(true);
    expect(compile(clash, { kit: KIT_STUB, compilerVersion: COMPILER_VERSION, servers: 'engine', wayOfWorking: 'skill' }).ok).toBe(true);
  });

  it('refuses a command of the same name, only when the skill is asked for', () => {
    const clash = structuredClone(SRC);
    const t = must(clash.workflows.flatMap((w) => w.steps).find((s) => s.kind === 'trigger' && s.on !== 'called'), 'trigger');
    if (t.kind !== 'trigger') throw new Error('not a trigger');
    t.command = 'way-of-working';
    const on = compile(clash, { kit: KIT_STUB, compilerVersion: COMPILER_VERSION, wayOfWorking: 'skill' });
    expect(on.diagnostics.some((d) => d.rule === 'F3' && /the suggested way of working/i.test(d.message))).toBe(true);
    expect(compile(clash, { kit: KIT_STUB, compilerVersion: COMPILER_VERSION }).ok).toBe(true);
  });
});

describe('loose steps', () => {
  const m = new Model(SRC);
  const agentSteps = SRC.workflows.flatMap((w) => w.steps.flatMap((s) => (s.kind === 'agent' ? [s] : [])));
  // the fixture's owner agent has 60 turns; its step says none of its own
  const owned = must(agentSteps.find((s) => m.agents.get(s.agent)?.limits?.maxTurns !== undefined), 'a step whose agent has a limit');
  const free = must(agentSteps.find((s) => m.agents.get(s.agent)?.limits?.maxTurns === undefined && s.doneWhen?.length), 'a step with no limit');

  it('takes the step\'s own turn limit, else its agent\'s', () => {
    expect(turnLimitOf(m.agents, owned)).toEqual({ turns: 60, from: 'agent' });
    expect(turnLimitOf(m.agents, { ...owned, limits: { maxTurns: 7 } })).toEqual({ turns: 7, from: 'step' });
    expect(turnLimitOf(m.agents, free)).toBeUndefined();
  });

  it('needs a done-when and a turn limit', () => {
    expect(looseStep(m.agents, owned)).toEqual({ turns: 60, from: 'agent' });
    expect(looseStep(m.agents, { ...owned, doneWhen: [] })).toBeUndefined();
    expect(looseStep(m.agents, free)).toBeUndefined();
    expect(looseStep(m.agents, { ...free, limits: { maxTurns: 9 } })).toEqual({ turns: 9, from: 'step' });
    expect(looseStep(m.agents, must(must(SRC.workflows[0], 'wf').steps.find((s) => s.kind === 'gate'), 'gate'))).toBeUndefined();
  });
});
