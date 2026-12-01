import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import type { FileEntry, Manifest, WorkflowFile } from '@flowbench/schema';
import { canonicalJson, compile, coversAllLines, sha256Hex, sourceHash, validate, withoutLayout } from '../../src/index.js';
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
    expect(file(tree.files, 'payload/flowbench/bin/fb.sh').target).toBe('.flowbench/bin/fb.sh');
    expect(file(tree.files, 'install.sh').policy).toBe('harness-only');
  });

  it('assigns policies and targets per 04-architecture §5', () => {
    const { tree } = run();
    const pol = (p: string) => [file(tree.files, p).policy, file(tree.files, p).target];
    expect(pol('payload/settings.json')).toEqual(['json-merge', '.claude/settings.json']);
    expect(pol('payload/claude-md-block.md')).toEqual(['md-block', 'CLAUDE.md']);
    expect(pol('payload/gitignore.lines')).toEqual(['lines', '.gitignore']);
    expect(pol('payload/gitattributes.lines')).toEqual(['lines', '.gitattributes']);
    expect(pol('payload/config.env')).toEqual(['once', '.flowbench/config.env']);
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
    // the message to owners is a forward note (run channel), so owner needs no SendMessage
    expect(owner.tools).not.toContain('SendMessage');
    const hooks = owner.hooks as { PreToolUse: Array<{ matcher: string; hooks: Array<{ type: string; command: string }> }> };
    expect(hooks.PreToolUse[0]!.matcher).toBe('Edit|Write');
    const cmd = hooks.PreToolUse[0]!.hooks[0]!.command;
    // reads .cwd from the hook input JSON without jq, and runs the script there
    expect(cmd).toContain(`grep -o '"cwd"`);
    expect(cmd).not.toContain('jq');
    expect(cmd).toContain('export FLOWBENCH_CWD="$cwd"; cd "$cwd"; bash "$CLAUDE_PROJECT_DIR/.flowbench/scripts/no-main-branch.sh" >&2 || exit 2');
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
    expect(ship).toContain('`fb.sh attempt $RUN ship.r4 3 --feedback "<their comment>" ship.spec ship.approve-spec`');
    expect(ship).toContain('`fb.sh attempt $RUN ship.r11 2 --feedback "<their comment>" ship.build build ship.summarize ship.approve-change`');
    expect(ship).toContain('add the line `Retry <k>/3 · loop ship.r4` to its prompt');
    expect(ship).toContain('`fb.sh gate $RUN ship.approve-spec approve`');
    expect(ship).toContain('Stop here and wait for the answer. Never decide yourself');
    expect(ship).toContain('Use the Skill tool on `build-run`');
    expect(build).toContain('name `implement-<n>`');
    expect(build).toContain('At most 3 at once');
    // checks and scripts run by manifest name, never as a free command
    expect(build).toContain('`fb.sh next-path $RUN reports/run-tests-<attempt>.md`');
    expect(build).toContain('`fb.sh check $RUN build.run-tests --timeout 900 run-tests <path>`');
    expect(build).toContain('--feedback-from <path>');
    expect(ship).toContain('`fb.sh script $RUN ship.summarize diff-stat .work/runs/$RUN/summary.md`');
    expect([ship, build].join('\n')).not.toMatch(/fb\.sh (check|script) [^`]* -- /);
    expect(build).toContain('`VERDICT FAIL build.run-tests exit=<code>`');
    expect(build).toContain('Say `WORKFLOW build DONE`');
    expect(ship.indexOf('## Stage 1')).toBeLessThan(ship.indexOf('## Stage 7'));
  });

  it('keeps the manifest, its payload copy and the prose consistent', () => {
    const { tree, manifest } = run();
    const a = JSON.parse(file(tree.files, 'manifest.json').content) as Manifest;
    expect(a).toEqual(manifest);
    expect(file(tree.files, 'payload/flowbench/manifest.json').content).toBe(file(tree.files, 'manifest.json').content);
    expect(manifest.harness).toEqual({ name: 'ship', version: '0.1.0', sourceHash: tree.sourceHash, compilerVersion: '0.1.0', kitVersion: '0.0.0-stub' });
    expect(manifest.entries).toEqual([{ trigger: 'start', command: '/ship', skill: 'ship', workflow: 'ship' }]);
    const build = manifest.workflows.find((w) => w.id === 'build')!;
    expect(build.stages).toEqual([['start'], ['write-tests'], ['implement'], ['run-tests'], ['finish']]);
    expect(build.loops).toEqual([{ connection: 'n7', from: 'run-tests', to: 'implement', maxAttempts: 3, counter: 'loops/build.n7.count', onExhausted: 'halt' }]);
    expect(build.steps.find((s) => s.id === 'implement')).toMatchObject({ depth: 1, agent: 'owner', job: '.flowbench/jobs/build/implement.md' });
    expect(new RegExp(build.steps.find((s) => s.id === 'implement')!.reportLine).test('REPORT implement-2 DONE branch=worktree-x')).toBe(true);
    expect(manifest.scripts.map((x) => [x.name, x.runtime])).toEqual([['run-tests', 'bash'], ['diff-stat', 'bash'], ['spec-lint', 'node'], ['no-main-branch', 'bash']]);
    expect(manifest.artifacts.find((a) => a.name === 'task-list')!.items).toBe('^- T[0-9]+:');
    expect(new RegExp(build.steps.find((s) => s.id === 'run-tests')!.reportLine).test('VERDICT FAIL build.run-tests exit=1')).toBe(true);
    const ship = manifest.workflows.find((w) => w.id === 'ship')!;
    expect(ship.gates.map((g) => g.decisions)).toEqual([
      [{ decision: 'approve', connection: 'r3', to: 'plan', advances: true }, { decision: 'reject', connection: 'r4', to: 'spec', advances: false }],
      [{ decision: 'approve', connection: 'r10', to: 'done', advances: true }, { decision: 'reject', connection: 'r11', to: 'build', advances: false }],
    ]);
    for (const s of manifest.workflows.flatMap((w) => w.steps)) {
      if (s.job) expect(tree.files.some((f) => f.target === s.job), s.job).toBe(true);
      if (s.script) expect(tree.files.some((f) => f.target === s.script), s.script).toBe(true);
    }
    expect(manifest.params).toEqual([{ name: 'test_command', default: 'npm test', workflows: ['ship', 'build'] }]);
  });

  it('a multi-word gate decision ("not-merged") validates, compiles and lands in the manifest and the GATE line', () => {
    const f = load('pad-like/workflow.json');
    const ship = f.workflows.find((w) => w.id === 'ship')!;
    const gate = ship.steps.find((s) => s.id === 'approve-change')!;
    if (gate.kind !== 'gate') throw new Error('approve-change is not a gate');
    gate.decisions = ['merged', 'not-merged'];
    for (const c of ship.connections) {
      if (c.from.step !== 'approve-change') continue;
      c.from.port = c.from.port === 'approve' ? 'merged' : 'not-merged';
    }
    expect(validate(f).filter((d) => d.level === 'error')).toEqual([]);
    const { tree, manifest } = run(f);
    const g = manifest.workflows.find((w) => w.id === 'ship')!.gates.find((x) => x.step === 'approve-change')!;
    expect(g.decisions).toEqual([
      { decision: 'merged', connection: 'r10', to: 'done', advances: true },
      { decision: 'not-merged', connection: 'r11', to: 'build', advances: false },
    ]);
    const line = manifest.workflows.find((w) => w.id === 'ship')!.steps.find((s) => s.id === 'approve-change')!.reportLine;
    expect(new RegExp(line).test('GATE ship.approve-change not-merged')).toBe(true);
    expect(new RegExp(line).test('GATE ship.approve-change not')).toBe(false);
    const skill = tree.files.filter((x) => x.content.includes('fb.sh gate')).map((x) => x.content).join('\n');
    expect(skill).toContain('not-merged');
    // a bad decision name is refused by the schema, with the same rule as port names
    gate.decisions = ['Not Merged', 'merged'];
    expect(validate(f).some((d) => d.rule === 'S0' && /decision name/.test(d.message))).toBe(true);
  });

  it('writes a settings fragment that runs scripts only through fb.sh, plus the agents permissions', () => {
    const { tree, manifest } = run();
    const s = JSON.parse(file(tree.files, 'payload/settings.json').content) as { permissions: Record<string, string[]>; worktree: unknown };
    expect(s.permissions.allow![0]).toBe('Bash(bash .flowbench/bin/fb.sh *)');
    for (const sc of manifest.scripts) expect(s.permissions.allow!.join(' ')).not.toContain(sc.file);
    expect(s.permissions.allow).toContain('Bash(git branch --show-current)');
    expect(s.permissions.allow).toContain('Bash(git commit *)');
    expect(s.permissions.deny).toEqual(['Edit(.flowbench/**)', 'Write(.flowbench/**)', 'Bash(git push *)']);
    expect(manifest.permissions.deny).toEqual(s.permissions.deny);
    expect(s.worktree).toEqual({ baseRef: 'head' });
    expect(manifest.permissions.allow).toEqual(s.permissions.allow);
  });

  it('bakes compile params in and points target params at fb.sh config', () => {
    const { tree } = run();
    // the source (harness.json, and its copy dressed into the repo) keeps its placeholders
    const all = tree.files.filter((f) => f.path !== 'harness.json' && f.path !== 'payload/flowbench/workflow.json').map((f) => f.content).join('\n');
    expect(all).not.toContain('{{max_task_hours}}');
    expect(all).not.toContain('{{test_command}}');
    expect(file(tree.files, 'payload/claude/skills/write-plan/SKILL.md').content).toContain('at most 2 hours each');
    // scripts never hard-code a branch: they ask fb.sh for the default branch
    expect(file(tree.files, 'payload/flowbench/scripts/no-main-branch.sh').content).toContain('fb.sh" default-branch');
    expect(file(tree.files, 'payload/flowbench/scripts/diff-stat.sh').content).toContain('fb.sh default-branch');
    expect(all).not.toMatch(/\bmain\.\.\.HEAD|= "main"/);
    expect(file(tree.files, 'payload/flowbench/jobs/build/implement.md').content).toContain('bash .flowbench/bin/fb.sh config test_command');
    expect(file(tree.files, 'payload/config.env').content).toContain('test_command=npm test\n');
  });

  it('writes harness.json canonically and a lock whose tree hash covers everything else', () => {
    const src = load('pad-like/workflow.json');
    const { tree } = run();
    expect(file(tree.files, 'harness.json').content).toBe(canonicalJson(withoutLayout(src)));
    // the repo gets the same source, so the app's engine can walk any run there from the repo alone
    const dressed = file(tree.files, 'payload/flowbench/workflow.json');
    expect(dressed.content).toBe(canonicalJson(withoutLayout(src)));
    expect(dressed.target).toBe('.flowbench/workflow.json');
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

  it('.gitattributes lines force LF on every managed file, and on no merged file of yours', () => {
    const { tree } = run(load('pad-like/workflow.json'));
    const lines = file(tree.files, 'payload/gitattributes.lines').content.split('\n').filter(Boolean);
    expect(lines.every((l) => l.endsWith(' text eol=lf'))).toBe(true);
    const covered = (t: string) => lines.some((l) => {
      const pat = l.slice(0, -' text eol=lf'.length);
      return pat.endsWith('/**') ? t.startsWith(pat.slice(0, -2)) : t === pat;
    });
    for (const f of tree.files) {
      if (!f.target) continue;
      if (f.policy === 'managed') expect(covered(f.target), f.target).toBe(true);
      if (f.policy === 'json-merge' || f.policy === 'md-block') expect(covered(f.target), f.target).toBe(false);
    }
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
    expect(changed).toContain('payload/flowbench/jobs/ship/plan.md');
    expect(changed).not.toContain('payload/claude/agents/owner.md');
    expect(b.files.map((f) => f.path)).not.toContain('payload/flowbench/scripts/spec-lint.py');
  });
});

/** Review round 1 (docs/review/round-1.md): the compiled harness follows the fb.sh v2 contract. */
describe('compile · review round 1', () => {
  const orch = (files: FileEntry[], wf: string) => file(files, `payload/claude/skills/${wf}-run/SKILL.md`).content;
  const job = (files: FileEntry[], wf: string, step: string) => file(files, `payload/flowbench/jobs/${wf}/${step}.md`).content;

  it('commits before worktree agents start and integrates their branches after the join (findings 1, 3)', () => {
    const build = orch(run().tree.files, 'build');
    const impl = build.slice(build.indexOf('### Implement'), build.indexOf('## Stage 3'));
    const commit = impl.indexOf('`fb.sh commit $RUN "build: before Implement"`');
    const dispatch = impl.indexOf('dispatch the `owner` agent');
    expect(commit).toBeGreaterThan(0);
    expect(commit).toBeLessThan(dispatch);
    expect(impl).toContain('`REPORT implement-<n> DONE branch=<branch>` | `fb.sh step $RUN build.implement.<n> done "branch=<branch>"`');
    expect(impl).toContain('`fb.sh integrate $RUN <branch> …`');
    expect(impl).toContain('`INTEGRATE FAILED <branch>` | `<branch>` conflicts with work already on the run branch');
    // the step is done only after its branches are on the run branch; tests run after that
    expect(impl.indexOf('`INTEGRATE OK <count>` | `fb.sh step $RUN build.implement done`')).toBeGreaterThan(impl.indexOf('integrate $RUN'));
    expect(build.indexOf('### Tests pass?')).toBeGreaterThan(build.indexOf('INTEGRATE OK'));
    // a step that is not in a worktree is neither committed for nor integrated
    const wt = build.slice(build.indexOf('### Write tests'), build.indexOf('## Stage 2'));
    expect(wt).not.toContain('fb.sh commit');
    expect(wt).not.toContain('integrate');
  });

  it('a worktree agent writes run files with fb.sh put and reads them with fb.sh path (finding 2)', () => {
    const { tree } = run();
    const impl = job(tree.files, 'build', 'implement');
    expect(impl).toContain('`bash .flowbench/bin/fb.sh put <run> changes/<n>.diff < .work/runs/<run>/changes/<n>.diff`');
    expect(impl).toContain('fb.sh path <run> <relpath>');
    expect(impl).toContain('`REPORT implement-<n> DONE branch=<branch>`');
    expect(impl).toContain('Commit your code change on your branch before you report');
    const all = tree.files.map((f) => f.content).join('\n');
    expect(all).not.toContain('git worktree list');
    // agents in the main checkout write run files directly
    expect(job(tree.files, 'build', 'write-tests')).not.toContain('fb.sh put');
  });

  it('a single (not dispatched per item) worktree step is integrated too', () => {
    const f = load('pad-like/workflow.json');
    const spec = f.library.agents.find((a) => a.name === 'spec-writer')!;
    spec.workspace = 'worktree';
    const ship = orch(run(f).tree.files, 'ship');
    const sec = ship.slice(ship.indexOf('### Write spec'), ship.indexOf('## Stage 2'));
    expect(sec).toContain('`fb.sh commit $RUN "ship: before Write spec"`');
    expect(sec).toContain('`REPORT spec DONE branch=<branch>`');
    expect(sec).toContain('with the branch it reported');
    expect(sec).toContain('`INTEGRATE OK <count>` | `fb.sh step $RUN ship.spec done`, then go on');
  });

  it('says how to resume each status and how to retry, reset or abandon a halted step (findings 4, 8)', () => {
    const { tree } = run();
    for (const wf of ['ship', 'build']) {
      const o = orch(tree.files, wf);
      for (const st of ['`done`, `skip`', '`start`', '`failed`', '`rejected`', '`blocked`']) expect(o, `${wf} ${st}`).toContain(`| ${st} |`);
      expect(o).toContain('`fb.sh reset-loop $RUN <loop>`');
      expect(o).toContain('`fb.sh abandon $RUN "<their reason>"`');
    }
    expect(orch(tree.files, 'build')).toContain('say `WORKFLOW build HALTED abandoned`');
  });

  it('passes feedback through attempt and fb.sh feedback, never as a placeholder path (findings 6, 7)', () => {
    const { tree } = run();
    for (const s of ['plan', 'spec']) expect(job(tree.files, 'ship', s)).toContain('First run `bash .flowbench/bin/fb.sh feedback <run> <loop>`');
    const all = tree.files.map((f) => f.content).join('\n');
    expect(all).not.toContain('Retry <k>/<max>: <feedback>');
    expect(all).not.toContain('k+1 after');
  });

  it('keeps Agent-tool names unique and waits for the next REPORT after a message (finding 9)', () => {
    const o = orch(run().tree.files, 'build');
    expect(o).toContain('Every Agent-tool name must be new in this session');
    expect(o).toContain('never SendMessage it again');
    expect(o).toContain('then wait for its next REPORT line');
  });

  it('decides per graph whether a message is a forward note or a best-effort live message (finding 10)', () => {
    const { tree } = run();
    // pad-like: Write tests runs before Implement, so its note waits in the run channel
    expect(job(tree.files, 'build', 'write-tests')).toContain('To "Implement" (it starts after you finish)');
    expect(job(tree.files, 'build', 'implement')).toContain('Before you start, run `bash .flowbench/bin/fb.sh inbox <run> implement`');
    // with the after connection moved past Implement both run in one stage: the message is live, best effort
    const f = load('pad-like/workflow.json');
    const b = f.workflows.find((w) => w.id === 'build')!;
    b.connections.find((c) => c.kind === 'after')!.to = { step: 'run-tests' };
    const r = run(f);
    expect(r.diagnostics).toEqual([]);
    const o = orch(r.tree.files, 'build');
    expect(o).toContain('Start these 2 steps in one message');
    expect(o).toContain('Talk to: <the names you gave "Implement">');
    expect(o).toContain('this is best effort');
    expect(job(r.tree.files, 'build', 'write-tests')).toContain('This is best effort');
    expect(job(r.tree.files, 'build', 'implement')).toContain('Before you report, run');
    expect(front(file(r.tree.files, 'payload/claude/agents/owner.md').content).tools).toContain('SendMessage');
  });

  it('never makes agents switch branches; Deliver names what is ready and assumes no hosting tool (findings 11, 12; docs/engine.md)', () => {
    const { tree } = run();
    const entry = file(tree.files, 'payload/claude/skills/ship/SKILL.md').content;
    expect(entry).toContain('`BRANCH <name>`');
    expect(entry).toContain('never switch branches');
    const ship = orch(tree.files, 'ship');
    expect(ship).toContain('never push and never open a pull request yourself');
    expect(ship).toContain('Publishing it is theirs');
    expect(ship).not.toMatch(/gh pr|git push/);
    expect(ship).toContain('`fb.sh default-branch`');
    const s = JSON.parse(file(tree.files, 'payload/settings.json').content) as { permissions: { allow: string[]; deny: string[] } };
    expect(s.permissions.deny).toContain('Bash(git push *)');
    expect(s.permissions.allow.some((x) => x.includes('push'))).toBe(false);
  });

  it('counts items only by the declared item format, else per list line (finding 16)', () => {
    expect(orch(run().tree.files, 'build')).toContain('each line that matches the regular expression `^- T[0-9]+:` is one item; no other line is an item');
    expect(job(run().tree.files, 'ship', 'plan')).toContain('Write each item as one line that matches the regular expression `^- T[0-9]+:`');
    const f = load('pad-like/workflow.json');
    delete f.library.artifacts.find((a) => a.name === 'task-list')!.items;
    expect(orch(run(f).tree.files, 'build')).toContain('one item per list line');
    f.library.artifacts.find((a) => a.name === 'task-list')!.items = '^- T[0-9+:';
    expect(compile(f, opts).diagnostics.map((d) => [d.rule, d.at.pointer])).toEqual([['F9', '/library/artifacts/3/items']]);
  });

  it('shows install as a plan and --apply as the write (finding 17)', () => {
    const readme = file(run().tree.files, 'README.md').content;
    expect(readme).toContain('./install.sh /path/to/repo             # show the plan');
    expect(readme).toContain('./install.sh /path/to/repo --apply');
    expect(readme).not.toContain('--dry-run');
  });

  it('starts every orchestrator body with the run id guard (finding 19)', () => {
    const { tree } = run();
    for (const wf of ['ship', 'build']) {
      const body = orch(tree.files, wf).replace(/^---\n[\s\S]*?\n---\n/, '');
      expect(body.split('\n')[0]).toBe('If you were not given a run id, stop and tell the user to run /ship.');
    }
  });

  it('ships a spec-lint that fails the unfilled template and passes a filled spec (finding 20)', () => {
    const { tree } = run();
    const dir = mkdtempSync(join(tmpdir(), 'fb-lint-'));
    const lint = join(dir, 'spec-lint.mjs');
    writeFileSync(lint, file(tree.files, 'payload/flowbench/scripts/spec-lint.mjs').content);
    const tpl = join(dir, 'template.md');
    writeFileSync(tpl, file(tree.files, 'payload/flowbench/artifacts/spec.md').content);
    const good = join(dir, 'good.md');
    writeFileSync(good, '# Spec\n\n## Goal\n\nFaster lists.\n\n## Behaviours\n\n- B1: the list loads in 1 s — example: 100 rows → 1 s\n\n## Non-goals\n');
    const lintOf = (p: string) => spawnSync(process.execPath, [lint, p], { encoding: 'utf8' });
    expect(lintOf(tpl).status).toBe(1);
    expect(lintOf(good).status).toBe(0);
    rmSync(dir, { recursive: true, force: true });
  });
});

/** Review round 2 (docs/review/round-2.md): the compiled harness follows the fb.sh v3 contract. */
describe('compile · review round 2', () => {
  const orch = (files: FileEntry[], wf: string) => file(files, `payload/claude/skills/${wf}-run/SKILL.md`).content;

  it('the entry skill stops on a refused run-start (dirty tree, harness not on the default branch) (1, 4)', () => {
    const entry = file(run().tree.files, 'payload/claude/skills/ship/SKILL.md').content;
    expect(entry).toContain('neither (it printed a `fb.sh: …` message instead): show the user the message and stop');
    expect(entry).toContain('needs a clean working tree');
  });

  it('denies edits to the harness files fb.sh runs, and lets worktree owners merge (2, 6)', () => {
    const s = JSON.parse(file(run().tree.files, 'payload/settings.json').content) as { permissions: Record<string, string[]> };
    for (const r of ['Edit(.flowbench/**)', 'Write(.flowbench/**)']) expect(s.permissions.deny).toContain(r);
    expect(s.permissions.allow).toContain('Bash(git merge *)');
    // no worktree agent: no merge rule, the deny rules stay
    const f = load('pad-like/workflow.json');
    for (const a of f.library.agents) delete a.workspace;
    const t = JSON.parse(file(run(f).tree.files, 'payload/settings.json').content) as { permissions: Record<string, string[]> };
    expect(t.permissions.allow).not.toContain('Bash(git merge *)');
    expect(t.permissions.deny).toContain('Edit(.flowbench/**)');
  });

  it('numbers <attempt> paths with fb.sh next-path and keeps the feedback after a reset (3)', () => {
    const { tree } = run();
    const build = orch(tree.files, 'build');
    const sec = build.slice(build.indexOf('### Tests pass?'), build.indexOf('## Stage 4'));
    expect(sec.indexOf('`fb.sh next-path $RUN reports/run-tests-<attempt>.md`')).toBeLessThan(sec.indexOf('fb.sh check'));
    expect(sec).toContain('add `--last` to get the same path again');
    expect(sec).not.toContain('<attempt>.md`.'); // the check and the feedback use the printed path
    expect(sec).not.toContain('LOOP build.n7');
    for (const wf of ['ship', 'build']) {
      const o = orch(tree.files, wf);
      expect(o).toContain('leave out its `--feedback` or `--feedback-from` option: fb.sh still holds the latest feedback');
      expect(o).toContain('run that line with `--last` first');
      expect(o).not.toContain('with the same feedback');
    }
  });

  it('re-adds the Retry line on resume from the RETRY state line (5)', () => {
    for (const wf of ['ship', 'build']) {
      const o = orch(run().tree.files, wf);
      const resume = o.slice(o.indexOf('## Resume'), o.indexOf('## Halt'));
      expect(resume).toContain('- `RETRY <loop> <k>/<max>`');
      expect(resume).toContain('add the line `Retry <k>/<max> · loop <loop>` to its prompt (for a Workflow step, to its arguments)');
    }
  });

  it('sends a conflicting item back to its owner through a merge loop, halting when it is exhausted (6)', () => {
    const build = orch(run().tree.files, 'build');
    const impl = build.slice(build.indexOf('### Implement'), build.indexOf('## Stage 3'));
    const row = impl.split('\n').find((l) => l.startsWith('| `INTEGRATE FAILED <branch>`'))!;
    expect(row).toContain('`fb.sh attempt $RUN build.implement.merge 2 --feedback "Your branch <branch> conflicts with the run branch.');
    expect(row).toContain('(git merge <branch>)');
    expect(row).toMatch(/" build\.implement\.<n>`\. On `ATTEMPT <k>\/2`: dispatch the `owner` agent for item `<n>`/);
    expect(row).toContain('the line `Retry <k>/2 · loop build.implement.merge`');
    expect(row).toContain('then run the integrate line again with every item\'s branch, the new one for `<n>`');
    expect(row).toContain('On `EXHAUSTED 2/2`: halt: `fb.sh halt $RUN build.implement "<branch> conflicts with the run branch"`');
    const loops = build.slice(build.indexOf('## Loops'));
    expect(loops).toContain('| `build.implement.merge` | "Implement" (a branch that conflicts at integrate) | "Implement" (that item) | 2 times | halt and ask the user |');
    // a worktree step another agent dispatches is not re-dispatched by the orchestrator: it halts
    expect(orch(run().tree.files, 'ship')).not.toContain('.merge');
  });

  it('tells the orchestrator CHECK lines are not steps, and GATE lines carry the comment (7, 8)', () => {
    for (const wf of ['ship', 'build']) {
      const o = orch(run().tree.files, wf);
      expect(o).toContain('- `CHECK <key> <status>`: a check an agent ran inside its own step. It is not a step');
      expect(o).toContain('- `GATE <key> <answer> "<comment>"`');
      expect(o).toContain('with the comment in quotes on that line (ask the user for it only when the line has none)');
    }
  });
});

describe('started workflows and sub-workflows', () => {
  it('gives every started workflow its own command; one people start can also run as a block', () => {
    const f = load('pad-like/workflow.json');
    const sub = f.workflows[1]!;
    const t = sub.steps.find((s) => s.kind === 'trigger') as { on: string; command?: string; id: string };
    t.on = 'manual';
    t.command = 'build-alone';
    const r = run(f);
    const entries = r.manifest.entries.map((e) => [e.command, e.workflow]);
    expect(entries).toContainEqual(['/' + (f.harness.namespace ?? '') + 'build-alone', sub.id]);
    expect(entries.length).toBe(2);
    const orch = (p: string) => r.tree.files.find((x) => x.path.endsWith(p))!.content;
    expect(orch(`${sub.id}-run/SKILL.md`)).toMatch(/or called by a parent orchestrator/);
    expect(orch(`${sub.id}-run/SKILL.md`)).toMatch(/If a parent workflow called you/);
    // the parent's block copies its inputs to where the sub-workflow's own Trigger writes them
    // (here both sides use the same run file, so there is nothing to copy)
    expect(orch(`${f.root}-run/SKILL.md`)).not.toMatch(/Before you start it, copy /);
  });
});

describe('gates write their wait (contract v5)', () => {
  const orch = (files: FileEntry[], wf: string) => file(files, `payload/claude/skills/${wf}-run/SKILL.md`).content;
  const gateSection = (o: string, key: string) => o.slice(o.indexOf(`Key \`${key}\``), o.indexOf('| Answer |', o.indexOf(`Key \`${key}\``)));

  it('starts every gate with the fb.sh wait line, then shows, asks, stops and records', () => {
    const ship = orch(run().tree.files, 'ship');
    const spec = gateSection(ship, 'ship.approve-spec');
    expect(spec).toContain(
      '1. `fb.sh wait $RUN ship.approve-spec gate "Build this spec?" --answers approve,reject --comment-on reject --show .work/runs/$RUN/spec.md --ask "the tech lead"`\n2. Show the user `.work/runs/$RUN/spec.md` and ask: "Build this spec?"',
    );
    expect(spec).toContain('\n3. Stop here and wait for the answer.');
    expect(spec).toContain('\n4. Record the answer and act:');
    // an item path is shown by its folder (no `<n>` on a shell line); no approvers, no --ask
    const change = gateSection(ship, 'ship.approve-change');
    expect(change).toContain('1. `fb.sh wait $RUN ship.approve-change gate "Ship this change?" --answers approve,reject --comment-on reject --show .work/runs/$RUN/changes,.work/runs/$RUN/summary.md`\n');
    expect(change).not.toContain('--ask');
  });

  it('leaves --comment-on out when no answer loops, and quotes the question for bash', () => {
    const f = load('pad-like/workflow.json');
    const ship = f.workflows.find((w) => w.id === 'ship')!;
    const gate = ship.steps.find((s) => s.id === 'approve-spec')!;
    if (gate.kind !== 'gate') throw new Error('approve-spec is not a gate');
    gate.question = 'Build "this" spec for `$HOME` \\ now?';
    // a gate whose answers all go on: nothing loops, so nothing needs a comment
    gate.decisions = ['approve', 'later'];
    const r4 = ship.connections.find((c) => c.id === 'r4')!;
    Object.assign(r4, { kind: 'handoff', from: { step: 'approve-spec', port: 'later' }, to: { step: 'plan', port: 'spec' } });
    delete (r4 as { maxAttempts?: number }).maxAttempts;
    const files = run(f).tree.files;
    const spec = gateSection(orch(files, 'ship'), 'ship.approve-spec');
    const line = /^1\. `(fb\.sh wait [^`\n]*)`$/m.exec(spec)?.[1];
    expect(line).toBe(`fb.sh wait $RUN ship.approve-spec gate "Build 'this' spec for '\\$HOME' \\\\ now?" --answers approve,later --show .work/runs/$RUN/spec.md --ask "the tech lead"`);
    // bash reads the quoted question back as one word, with no expansion
    const echoed = spawnSync('bash', ['-c', `printf %s ${line!.slice(line!.indexOf('"'), line!.indexOf(' --answers'))}`], { encoding: 'utf8' }).stdout;
    expect(echoed).toBe("Build 'this' spec for '$HOME' \\ now?");
  });

  it('tells Resume what a WAIT line means, in every orchestrator', () => {
    for (const wf of ['ship', 'build']) {
      expect(orch(run().tree.files, wf)).toContain('- `WAIT <key> <kind> "<question>"`: the run was waiting for an answer at that step: ask again as its step (or "Halt") says; the answer may already be in the user\'s next message.');
    }
  });
});

describe('copies of a nested workflow', () => {
  // The build block runs once per task: one workflow-runner copy per item.
  const f = load('pad-like/workflow.json') as unknown as { workflows: Array<{ id: string; connections: Array<Record<string, unknown>> }> };
  const c = f.workflows.find((w) => w.id === 'ship')!.connections.find((x) => x.id === 'r6')!;
  Object.assign(c, { kind: 'dispatch', forEach: 'tasks', fanOut: 3 });
  const res = compile(f, opts);
  const files = res.tree?.files ?? [];
  it('compiles', () => expect(res.ok, JSON.stringify(res.diagnostics)).toBe(true));
  it('marks each copy with its item before it starts it', () => {
    const skill = file(files, 'payload/claude/skills/ship-run/SKILL.md').content;
    expect(skill).toContain('`fb.sh step $RUN ship.build.<n> start "<the item>"`');
    expect(skill).toContain('`Run $RUN. Skill: build-run. Copy <n>. Item <n>: <the item>`');
  });
  it('tells the runner to put its copy id in every key and every prompt', () => {
    const runner = file(files, 'payload/claude/agents/workflow-runner.md').content;
    expect(runner).toContain('`<workflow>.<step>` becomes `<workflow>.<copy>.<step>`');
    expect(runner).toContain('`Run <run>. Copy <copy>.`');
    expect(runner).toContain('`<copy>-<n>`');
    expect(runner).toContain('`copies/<copy>/…`');
  });
  it('gives each copy its own folder and merges them into the block\'s output', () => {
    const skill = file(files, 'payload/claude/skills/ship-run/SKILL.md').content;
    const inner = file(files, 'payload/claude/skills/build-run/SKILL.md').content;
    // a file per copy is merged into the block's output, at the path it always had
    expect(skill).toContain('`fb.sh gather $RUN tests.md ship.build copies/{n}/tests.md`');
    expect(skill).toContain('writes `.work/runs/$RUN/copies/*/changes/<n>.diff` (one per item), `.work/runs/$RUN/tests.md`');
    // a file per item stays in each copy's folder; a gate shows the folder of every copy
    expect(skill).not.toContain('gather $RUN changes');
    expect(skill).toContain('--show .work/runs/$RUN/copies,');
    expect(inner).toContain('`.work/runs/$RUN/copies/<copy>/tests.md`');
    expect(inner).toContain('`<copy>` is the copy id');
    const job = file(files, 'payload/flowbench/jobs/build/write-tests.md').content;
    expect(job).toContain('`.work/runs/<run>/copies/<copy>/tests.md`');
    expect(job).toContain('`<copy>` the copy id');
    // an undispatched nested workflow keeps its paths
    expect(file(compile(load('pad-like/workflow.json'), opts).tree!.files, 'payload/claude/skills/build-run/SKILL.md').content).not.toContain('copies/');
  });
});
