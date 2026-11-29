import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import type { FileEntry, Manifest, WorkflowFile } from '@flowbench/schema';
import { canonicalJson, compile, coversAllLines, sha256Hex, sourceHash, withoutLayout } from '../../src/index.js';
import { COMPILER_VERSION, KIT_STUB } from '../kit-stub.js';

const FIXTURES = fileURLToPath(new URL('../../../../fixtures/', import.meta.url));
const load = (rel: string): WorkflowFile => JSON.parse(readFileSync(FIXTURES + rel, 'utf8')) as WorkflowFile;
const opts = { kit: KIT_STUB, compilerVersion: COMPILER_VERSION };
const run = (f: unknown = load('pad-like/workflow.json')) => {
  const r = compile(f, opts);
  if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
  return { ...r, tree: r.tree!, manifest: r.manifest! };
};
const file = (files: FileEntry[], path: string) => {
  const f = files.find((x) => x.path === path);
  if (!f) throw new Error('missing ' + path);
  return f;
};
const front = (content: string): Record<string, unknown> => {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(content);
  if (!m) throw new Error('no frontmatter');
  return parseYaml(m[1]!) as Record<string, unknown>;
};
const hashOf = (files: FileEntry[]) => sha256Hex(files.map((f) => `${f.path}\0${f.executable ? 755 : 644}\0${f.sha256}\n`).join(''));

describe('compile', () => {
  it('compiles the pad-like fixture with no diagnostics', () => {
    const r = run();
    expect(r.ok).toBe(true);
    expect(r.diagnostics).toEqual([]);
    expect(r.tree.sourceHash).toBe(sourceHash(load('pad-like/workflow.json')));
  });

  it('refuses a file with errors and returns no tree', () => {
    const r = compile(load('invalid/c22-gate-decision-unwired.json'), opts);
    expect(r.ok).toBe(false);
    expect(r.tree).toBeUndefined();
    expect(r.diagnostics.map((d) => d.rule)).toContain('C22');
    expect(compile({ format: 'nope' }, opts).diagnostics[0]!.rule).toBe('S0');
  });

  it('compiles a file with only warnings', () => {
    const r = compile(load('invalid/warnings/f16-schedule-trigger.json'), opts);
    expect(r.ok).toBe(true);
    expect(r.diagnostics.every((d) => d.level === 'warning')).toBe(true);
  });

  it('is deterministic: same bytes and hash; layout and key order do not matter', () => {
    const a = run();
    const b = run();
    expect(b.tree).toEqual(a.tree);
    const moved = load('pad-like/workflow.json');
    moved.workflows[0]!.layout = { positions: { start: { x: 999, y: 1 } } };
    const rev = (v: unknown): unknown =>
      Array.isArray(v) ? v.map(rev) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, rev(x)])) : v;
    const reordered = rev(moved);
    expect(Object.keys(reordered as object)[0]).toBe('root');
    expect(run(reordered).tree.hash).toBe(a.tree.hash);
  });

  it('builds a sorted tree with correct hashes', () => {
    const { tree } = run();
    const paths = tree.files.map((f) => f.path);
    expect(paths).toEqual([...paths].sort());
    expect(new Set(paths).size).toBe(paths.length);
    for (const f of tree.files) {
      expect(f.sha256, f.path).toBe(sha256Hex(f.content));
      expect(f.content.endsWith('\n'), f.path).toBe(true);
      expect(f.content.includes('\r'), f.path).toBe(false);
    }
    expect(tree.hash).toBe(hashOf(tree.files));
  });

  it('gives every line of every file an origin (full coverage)', () => {
    const { tree } = run();
    for (const f of tree.files) {
      expect(coversAllLines(f.content, f.lines), f.path).toBe(true);
      expect(f.sources.length, f.path).toBeGreaterThan(0);
    }
  });

  it('makes every step and every used Library entity the origin of at least one line', () => {
    const src = load('pad-like/workflow.json');
    const { tree, manifest } = run();
    const generated = tree.files.filter((f) => f.path !== 'harness.json' && f.path !== 'origins.json');
    const has = (kind: string, id: string, wf?: string) =>
      generated.some((f) => f.sources.some((o) => o.kind === kind && o.id === id && (wf === undefined || o.workflow === wf)));
    for (const w of src.workflows) {
      expect(has('workflow', w.id, w.id), w.id).toBe(true);
      for (const s of w.steps) expect(has('step', s.id, w.id), `${w.id}/${s.id}`).toBe(true);
      for (const c of w.connections) expect(has('connection', c.id, w.id), `${w.id}/${c.id}`).toBe(true);
    }
    for (const a of manifest.agents) expect(has('agent', a.name), a.name).toBe(true);
    for (const k of src.library.skills) expect(has('skill', k.name), k.name).toBe(true);
    for (const r of src.library.rules) expect(has('rule', r.name), r.name).toBe(true);
    for (const s of src.library.scripts) expect(has('script', s.name), s.name).toBe(true);
    for (const a of src.library.artifacts) expect(has('artifact', a.name), a.name).toBe(true);
    for (const p of src.params ?? []) if (p.scope === 'target') expect(has('param', p.name), p.name).toBe(true);
  });

  it('copies kit files unchanged with kit origins and their exec bits', () => {
    const { tree } = run();
    for (const [path, k] of Object.entries(KIT_STUB.files)) {
      const f = file(tree.files, path);
      expect(f.content).toBe(k.content);
      expect(f.executable).toBe(k.executable);
      expect(f.sources).toEqual([{ kind: 'kit', id: path }]);
    }
    expect(file(tree.files, 'payload/claude/flowbench/bin/fb.sh').target).toBe('.claude/flowbench/bin/fb.sh');
    expect(file(tree.files, 'install.sh').policy).toBe('harness-only');
  });

  it('assigns policies and targets per 04-architecture §5', () => {
    const { tree } = run();
    const pol = (p: string) => [file(tree.files, p).policy, file(tree.files, p).target];
    expect(pol('payload/settings.json')).toEqual(['json-merge', '.claude/settings.json']);
    expect(pol('payload/claude-md-block.md')).toEqual(['md-block', 'CLAUDE.md']);
    expect(pol('payload/gitignore.lines')).toEqual(['lines', '.gitignore']);
    expect(pol('payload/config.env')).toEqual(['once', '.claude/flowbench/config.env']);
    expect(pol('payload/claude/agents/owner.md')).toEqual(['managed', '.claude/agents/owner.md']);
    expect(pol('harness.json')).toEqual(['harness-only', undefined]);
    for (const f of tree.files) if (!f.path.startsWith('payload/')) expect(f.target, f.path).toBeUndefined();
    for (const f of tree.files.filter((x) => x.path.includes('/flowbench/scripts/'))) expect(f.executable, f.path).toBe(true);
  });

  it('emits valid Claude Code subagent frontmatter', () => {
    const { tree, manifest } = run();
    const allowed = ['name', 'description', 'tools', 'disallowedTools', 'model', 'effort', 'maxTurns', 'skills', 'memory', 'isolation', 'hooks'];
    const agents = tree.files.filter((f) => f.path.startsWith('payload/claude/agents/'));
    expect(agents.map((f) => f.path)).toEqual(manifest.agents.map((a) => 'payload/claude/' + a.file.slice('.claude/'.length)).sort());
    for (const f of agents) {
      const fm = front(f.content);
      for (const k of Object.keys(fm)) expect(allowed, `${f.path}: ${k}`).toContain(k);
      expect(fm.name).toBe(f.path.replace(/^.*\/(.*)\.md$/, '$1'));
      expect(typeof fm.description).toBe('string');
      expect(['sonnet', 'opus', 'haiku', 'inherit']).toContain(fm.model);
      if (fm.tools !== undefined) expect(fm.tools).toMatch(/^[A-Za-z_]+(, [A-Za-z_]+)*$/);
    }
    const owner = front(file(tree.files, 'payload/claude/agents/owner.md').content);
    expect(owner.isolation).toBe('worktree');
    expect(owner.tools).toContain('SendMessage');
    expect(owner.hooks).toEqual({
      PreToolUse: [{ matcher: 'Edit|Write', hooks: [{ type: 'command', command: 'bash "$CLAUDE_PROJECT_DIR/.claude/flowbench/scripts/no-main-branch.sh" >&2 || exit 2' }] }],
    });
    expect(front(file(tree.files, 'payload/claude/agents/planner.md').content).tools).toBe('Read, Grep, Glob, Write, Bash');
  });

  it('emits entry, orchestrator and library skills with the right frontmatter', () => {
    const { tree } = run();
    const entry = front(file(tree.files, 'payload/claude/skills/ship/SKILL.md').content);
    expect(entry).toMatchObject({ name: 'ship', 'argument-hint': '<request or path to a ticket file>', 'disable-model-invocation': true });
    for (const wf of ['ship', 'build']) {
      const o = file(tree.files, `payload/claude/skills/${wf}-run/SKILL.md`);
      expect(front(o.content)).toMatchObject({ name: `${wf}-run`, 'user-invocable': false });
    }
    expect(front(file(tree.files, 'payload/claude/skills/write-plan/SKILL.md').content)).toMatchObject({ name: 'write-plan', 'user-invocable': false });
  });

  it('writes the control flow into the orchestrator prose', () => {
    const { tree } = run();
    const ship = file(tree.files, 'payload/claude/skills/ship-run/SKILL.md').content;
    const build = file(tree.files, 'payload/claude/skills/build-run/SKILL.md').content;
    expect(ship).toContain('`fb.sh attempt $RUN ship.r4 3 ship.spec ship.approve-spec`');
    expect(ship).toContain('`fb.sh attempt $RUN ship.r11 2 ship.build build ship.summarize ship.approve-change`');
    expect(ship).toContain('`fb.sh gate $RUN ship.approve-spec approve`');
    expect(ship).toContain('Stop here and wait for the answer. Never decide yourself');
    expect(ship).toContain('Use the Skill tool on `build-run`');
    expect(build).toContain('Start these 2 steps in one message');
    expect(build).toContain('name `implement-<n>`');
    expect(build).toContain('At most 3 at once');
    expect(build).toContain('`fb.sh check $RUN build.run-tests --timeout 900 -- bash .claude/flowbench/scripts/run-tests.sh .work/runs/$RUN/reports/run-tests-<attempt>.md`');
    expect(build).toContain('`VERDICT FAIL build.run-tests exit=<code>`');
    expect(build).toContain('Say `WORKFLOW build DONE`');
    expect(ship.indexOf('## Stage 1')).toBeLessThan(ship.indexOf('## Stage 7'));
  });

  it('keeps the manifest, its payload copy and the prose consistent', () => {
    const { tree, manifest } = run();
    const a = JSON.parse(file(tree.files, 'manifest.json').content) as Manifest;
    expect(a).toEqual(manifest);
    expect(file(tree.files, 'payload/claude/flowbench/manifest.json').content).toBe(file(tree.files, 'manifest.json').content);
    expect(manifest.harness).toEqual({ name: 'ship', version: '0.1.0', sourceHash: tree.sourceHash, compilerVersion: '0.1.0', kitVersion: '0.0.0-stub' });
    expect(manifest.entries).toEqual([{ trigger: 'start', command: '/ship', skill: 'ship', workflow: 'ship' }]);
    const build = manifest.workflows.find((w) => w.id === 'build')!;
    expect(build.stages).toEqual([['start'], ['write-tests', 'implement'], ['run-tests'], ['finish']]);
    expect(build.loops).toEqual([{ connection: 'n7', from: 'run-tests', to: 'implement', maxAttempts: 3, counter: 'loops/build.n7.count', onExhausted: 'halt' }]);
    expect(build.steps.find((s) => s.id === 'implement')).toMatchObject({ depth: 1, agent: 'owner', job: '.claude/flowbench/jobs/build/implement.md' });
    expect(new RegExp(build.steps.find((s) => s.id === 'implement')!.reportLine).test('REPORT implement-2 DONE')).toBe(true);
    expect(new RegExp(build.steps.find((s) => s.id === 'run-tests')!.reportLine).test('VERDICT FAIL build.run-tests exit=1')).toBe(true);
    const ship = manifest.workflows.find((w) => w.id === 'ship')!;
    expect(ship.gates.map((g) => g.decisions)).toEqual([
      [{ decision: 'approve', connection: 'r3', to: 'plan' }, { decision: 'reject', connection: 'r4', to: 'spec' }],
      [{ decision: 'approve', connection: 'r10', to: 'done' }, { decision: 'reject', connection: 'r11', to: 'build' }],
    ]);
    for (const s of manifest.workflows.flatMap((w) => w.steps)) {
      if (s.job) expect(tree.files.some((f) => f.target === s.job), s.job).toBe(true);
      if (s.script) expect(tree.files.some((f) => f.target === s.script), s.script).toBe(true);
    }
    expect(manifest.params).toEqual([{ name: 'test_command', default: 'npm test' }]);
  });

  it('writes a settings fragment with one allow rule per script and the agents permissions', () => {
    const { tree, manifest } = run();
    const s = JSON.parse(file(tree.files, 'payload/settings.json').content) as { permissions: Record<string, string[]>; worktree: unknown };
    expect(s.permissions.allow![0]).toBe('Bash(bash .claude/flowbench/bin/fb.sh *)');
    for (const sc of manifest.scripts) expect(s.permissions.allow).toContain(sc.allow);
    expect(s.permissions.allow).toContain('Bash(git commit *)');
    expect(s.permissions.deny).toEqual(['Bash(git push *)']);
    expect(s.worktree).toEqual({ baseRef: 'head' });
    expect(manifest.permissions.allow).toEqual(s.permissions.allow);
  });

  it('bakes compile params in and points target params at fb.sh config', () => {
    const { tree } = run();
    const all = tree.files.filter((f) => f.path !== 'harness.json').map((f) => f.content).join('\n');
    expect(all).not.toContain('{{base_branch}}');
    expect(all).not.toContain('{{test_command}}');
    expect(file(tree.files, 'payload/claude/flowbench/scripts/no-main-branch.sh').content).toContain('"main"');
    expect(file(tree.files, 'payload/claude/flowbench/jobs/build/implement.md').content).toContain('bash .claude/flowbench/bin/fb.sh config test_command');
    expect(file(tree.files, 'payload/config.env').content).toContain('test_command=npm test\n');
  });

  it('writes harness.json canonically and a lock whose tree hash covers everything else', () => {
    const src = load('pad-like/workflow.json');
    const { tree } = run();
    expect(file(tree.files, 'harness.json').content).toBe(canonicalJson(withoutLayout(src)));
    const lock = JSON.parse(file(tree.files, 'harness.lock.json').content) as Record<string, string>;
    expect(lock).toMatchObject({ name: 'ship', version: '0.1.0', sourceHash: tree.sourceHash, compilerVersion: '0.1.0', kitVersion: '0.0.0-stub' });
    expect(lock.treeHash).toBe(hashOf(tree.files.filter((f) => f.path !== 'harness.lock.json')));
    const origins = JSON.parse(file(tree.files, 'origins.json').content) as Record<string, unknown>;
    for (const f of tree.files) {
      if (f.path === 'origins.json' || f.sources.every((o) => o.kind === 'kit')) expect(origins[f.path]).toBeUndefined();
      else expect(origins[f.path], f.path).toEqual(f.lines);
    }
    const block = file(tree.files, 'payload/claude-md-block.md').content;
    expect(block.startsWith('<!-- flowbench:begin ship -->\n')).toBe(true);
    expect(block.endsWith('<!-- flowbench:end ship -->\n')).toBe(true);
    expect(file(tree.files, 'payload/gitignore.lines').content).toBe('.work/\n.claude/worktrees/\n*.flowbench-new\n');
  });

  it('applies the namespace to every emitted agent and skill', () => {
    const f = load('pad-like/workflow.json');
    f.harness.namespace = 'fb-';
    const { tree } = run(f);
    const paths = tree.files.map((x) => x.path);
    expect(paths).toContain('payload/claude/agents/fb-owner.md');
    expect(paths).toContain('payload/claude/skills/fb-ship/SKILL.md');
    expect(paths).toContain('payload/claude/skills/fb-ship-run/SKILL.md');
    expect(paths).toContain('payload/claude/skills/fb-write-plan/SKILL.md');
    expect(front(file(tree.files, 'payload/claude/agents/fb-planner.md').content).skills).toEqual(['fb-write-plan']);
    const orch = file(tree.files, 'payload/claude/skills/fb-ship-run/SKILL.md').content;
    expect(orch).toContain('Dispatch the `fb-spec-writer` agent');
    expect(orch).toContain('Use the Skill tool on `fb-build-run`');
  });

  it('compiles v2 and changes only what the change touches', () => {
    const a = run().tree;
    const b = run(load('pad-like/workflow.v2.json')).tree;
    const changed = b.files.filter((f) => a.files.find((x) => x.path === f.path)?.sha256 !== f.sha256).map((f) => f.path);
    expect(changed).toContain('payload/claude/agents/spec-writer.md');
    expect(changed).toContain('payload/claude/flowbench/jobs/ship/plan.md');
    expect(changed).not.toContain('payload/claude/agents/owner.md');
    expect(b.files.map((f) => f.path)).not.toContain('payload/claude/flowbench/scripts/spec-lint.py');
  });
});
