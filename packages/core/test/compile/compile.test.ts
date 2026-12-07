import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import type { FileEntry, Manifest, WorkflowFile } from '@flowbench/schema';
import { canonicalJson, compile, coversAllLines, sha256Hex, sourceHash, validate, withoutLayout } from '../../src/index.js';
import { COMPILER_VERSION, KIT_STUB } from '../kit-stub.js';
import { must } from '../../src/fault.js';
import { hookAgent, hookCommand, SESSION_RECORDER } from '../../src/compile/perms.js';
import { HOOK_RUNNER, HOOK_RUNNER_PATH } from '../../src/compile/hookrunner.js';

const FIXTURES = fileURLToPath(new URL('../../../../fixtures/', import.meta.url));
const load = (rel: string): WorkflowFile => JSON.parse(readFileSync(FIXTURES + rel, 'utf8')) as WorkflowFile;
const opts = { kit: KIT_STUB, compilerVersion: COMPILER_VERSION };
const run = (f: unknown = load('pad-like/workflow.json')) => {
  const r = compile(f, opts);
  if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
  return { ...r, tree: must(r.tree, 'r.tree'), manifest: must(r.manifest, 'r.manifest') };
};
const file = (files: FileEntry[], path: string) => {
  const f = files.find((x) => x.path === path);
  if (!f) throw new Error('missing ' + path);
  return f;
};
const front = (content: string): Record<string, unknown> => {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(content);
  if (!m) throw new Error('no frontmatter');
  return parseYaml(must(m[1], 'm[1]')) as Record<string, unknown>;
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
    expect(must(compile({ format: 'nope' }, opts).diagnostics[0], 'compile({ format: \'nope\' }, opts).diagnostics[0]').rule).toBe('S0');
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
    must(moved.workflows[0], 'moved.workflows[0]').layout = { positions: { start: { x: 999, y: 1 } } };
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
    const allowed = ['name', 'description', 'tools', 'disallowedTools', 'model', 'effort', 'maxTurns', 'skills', 'memory', 'isolation'];
    const agents = tree.files.filter((f) => f.path.startsWith('payload/claude/agents/'));
    expect(agents.map((f) => f.path)).toEqual(manifest.agents.map((a) => 'payload/claude/' + a.file.slice('.claude/'.length)).sort());
    for (const f of agents) {
      const fm = front(f.content);
      for (const k of Object.keys(fm)) expect(allowed, `${f.path}: ${k}`).toContain(k);
      expect(fm['name']).toBe(f.path.replace(/^.*\/(.*)\.md$/, '$1'));
      expect(typeof fm['description']).toBe('string');
      expect(['sonnet', 'opus', 'haiku', 'inherit']).toContain(fm['model']);
      if (fm['tools'] !== undefined) expect(fm['tools']).toMatch(/^[A-Za-z_]+(, [A-Za-z_]+)*$/);
    }
    const owner = front(file(tree.files, 'payload/claude/agents/owner.md').content);
    expect(owner['isolation']).toBe('worktree');
    // the message to owners is a forward note (run channel), so owner needs no SendMessage
    expect(owner['tools']).not.toContain('SendMessage');
    // the tools its definition gives, nothing added for the platform
    expect(front(file(tree.files, 'payload/claude/agents/planner.md').content)['tools']).toBe('Read, Grep, Glob, Write');
  });

  it("puts each agent's hooks in settings.json, run only in that agent's session, with the input on the script's stdin (QA P15-5)", () => {
    const { tree } = run();
    // frontmatter hooks of a project agent wait for a workspace trust dialog no engine run accepts
    expect(front(file(tree.files, 'payload/claude/agents/owner.md').content)['hooks']).toBeUndefined();
    type Entry = { matcher?: string; hooks: Array<{ type: string; command: string }> };
    const settings = JSON.parse(file(tree.files, 'payload/settings.json').content) as { hooks: { PreToolUse: Entry[]; SessionStart: Entry[] } };
    // the session records its agent first, so the agent's hooks know its subagents' calls
    expect(settings.hooks.SessionStart).toEqual([{ hooks: [{ type: 'command', command: SESSION_RECORDER }] }]);
    const entry = must(settings.hooks.PreToolUse[0], 'settings.hooks.PreToolUse[0]');
    expect(entry.matcher).toBe('Edit|Write');
    const cmd = must(entry.hooks[0], 'entry.hooks[0]').command;
    // the owner's hook: it runs for the owner and the subagents it starts (the next test runs it)
    expect(hookAgent(cmd)).toBe('owner');
    expect(hookAgent(SESSION_RECORDER)).toBeUndefined();
    // a call of the platform's runner, which parses the input as JSON (no reading by field order)
    expect(cmd).toBe(`node "$CLAUDE_PROJECT_DIR/.flowbench/bin/claude-hook.mjs" run 'owner' 'bash' '.flowbench/scripts/no-main-branch.sh' || exit 2`);
    expect(file(tree.files, 'payload/flowbench/bin/claude-hook.mjs').content).toBe(HOOK_RUNNER.endsWith('\n') ? HOOK_RUNNER : `${HOOK_RUNNER}\n`);
  });

  it("a hook command runs the script on the hook's input for its agent and the subagents it starts, and for no other agent", () => {
    const cmd = hookCommand('owner', 'sh', 'probe.sh');
    const dir = mkdtempSync(join(tmpdir(), 'fb-hook-'));
    // the runner where the harness puts it, called as settings.json calls it
    mkdirSync(join(dir, '.flowbench/bin'), { recursive: true });
    writeFileSync(join(dir, HOOK_RUNNER_PATH), HOOK_RUNNER);
    const env = { ...process.env, CLAUDE_PROJECT_DIR: dir, TMPDIR: dir };
    writeFileSync(join(dir, 'probe.sh'), 'input="$(cat)"; case "$input" in *forbidden*) echo "no: $FLOWBENCH_CWD" >&2; exit 1 ;; esac; exit 0\n');
    // Claude Code's input (in any field order: it is parsed)
    const sh = (command: string, input: Record<string, unknown> | string) => spawnSync('sh', ['-c', command], { input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8', env });
    const start = (session: string, agent?: string) => sh(SESSION_RECORDER, { session_id: session, cwd: dir, ...(agent ? { agent_type: agent } : {}), hook_event_name: 'SessionStart', source: 'startup' });
    const call = (session: string, who: { agent: string; sub?: boolean }, command: string) =>
      sh(cmd, { session_id: session, cwd: dir, ...(who.sub ? { agent_id: 'a1' } : {}), agent_type: who.agent, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } });
    try {
      expect(start('s-owner', 'owner')).toMatchObject({ status: 0, stdout: '' });
      expect(start('s-planner', 'planner').status).toBe(0);
      expect(start('s-plain').status).toBe(0);
      // the agent itself
      expect(call('s-owner', { agent: 'owner' }, 'echo forbidden')).toMatchObject({ status: 2, stderr: `no: ${dir}\n` });
      expect(call('s-owner', { agent: 'owner' }, 'echo fine').status).toBe(0);
      // a subagent it starts names itself, not the owner: the session's record says whose it is
      expect(call('s-owner', { agent: 'general-purpose', sub: true }, 'echo forbidden').status).toBe(2);
      expect(call('s-owner', { agent: 'general-purpose', sub: true }, 'echo fine').status).toBe(0);
      // other agents, their subagents, and a session with no agent: not the owner's hook
      expect(call('s-planner', { agent: 'planner' }, 'echo forbidden').status).toBe(0);
      expect(call('s-planner', { agent: 'owner', sub: true }, 'echo forbidden').status).toBe(0);
      expect(call('s-plain', { agent: 'general-purpose', sub: true }, 'echo forbidden').status).toBe(0);
      expect(call('s-owner2', { agent: 'owner-two' }, 'echo forbidden').status).toBe(0);
      // a call whose text names the owner is still the planner's, wherever the field comes
      expect(call('s-planner', { agent: 'planner' }, 'echo forbidden "agent_type":"owner"').status).toBe(0);
      const forged = `{"tool_input":{"command":"echo forbidden \\"agent_type\\":\\"planner\\""},"session_id":"s-owner","cwd":${JSON.stringify(dir)},"agent_type":"owner"}`;
      expect(sh(cmd, forged).status).toBe(2);
      // the record is written once: a second SessionStart cannot change whose session it is
      expect(start('s-owner', 'planner').status).toBe(0);
      expect(call('s-owner', { agent: 'general-purpose', sub: true }, 'echo forbidden').status).toBe(2);
      // a runner that cannot start blocks the call (Claude Code lets any exit but 2 through)
      if (process.platform !== 'win32') expect(spawnSync('/bin/sh', ['-c', cmd], { input: '{}', encoding: 'utf8', env: { ...env, PATH: '/nonexistent' } }).status).toBe(2);
      // input that is not JSON is blocked, saying why
      const notJson = sh(cmd, 'not json');
      expect(notJson.status).toBe(2);
      expect(notJson.stderr).toContain('not JSON');
      // a subagent in a session with no record cannot be told apart: blocked, saying why
      const lost = call('s-unknown', { agent: 'general-purpose', sub: true }, 'echo fine');
      expect(lost.status).toBe(2);
      expect(lost.stderr).toContain('has no record of its agent');
      // a session id that is not an id is never a path
      expect(start('../x', 'owner').status).toBe(0);
      expect(call('../x', { agent: 'general-purpose', sub: true }, 'echo fine').status).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('emits the library skills only: no command, orchestrator, job file or CLAUDE.md block (docs/engine.md)', () => {
    const { tree } = run();
    const skills = tree.files.filter((f) => f.path.startsWith('payload/claude/skills/')).map((f) => f.path);
    expect(skills).toEqual(['payload/claude/skills/write-plan/SKILL.md']);
    expect(front(file(tree.files, 'payload/claude/skills/write-plan/SKILL.md').content)).toMatchObject({ name: 'write-plan', 'user-invocable': false });
    const paths = tree.files.map((f) => f.path);
    expect(paths.filter((x) => /jobs\/|claude-md|agents-md|targets\/|workflow-runner/.test(x))).toEqual([]);
    // nothing the harness puts in front of an agent speaks the platform's protocol
    for (const f of tree.files.filter((x) => x.target?.startsWith('.claude/'))) expect(f.content, f.path).not.toMatch(/REPORT|fb\.sh (dispatch|log|put|path|feedback)|job file/);
  });

  it('keeps the manifest, its payload copy and the prose consistent', () => {
    const { tree, manifest } = run();
    const a = JSON.parse(file(tree.files, 'manifest.json').content) as Manifest;
    expect(a).toEqual(manifest);
    expect(file(tree.files, 'payload/flowbench/manifest.json').content).toBe(file(tree.files, 'manifest.json').content);
    expect(manifest.harness).toEqual({ name: 'ship', version: '0.1.0', sourceHash: tree.sourceHash, compilerVersion: '0.1.0', kitVersion: '0.0.0-stub' });
    expect(manifest.entries).toEqual([{ trigger: 'start', command: '/ship', skill: 'ship', workflow: 'ship' }]);
    const build = must(manifest.workflows.find((w) => w.id === 'build'), 'manifest.workflows.find((w) => w.id === \'build\')');
    expect(build.stages).toEqual([['start'], ['write-tests'], ['implement'], ['run-tests'], ['finish']]);
    expect(build.loops).toEqual([{ connection: 'n7', from: 'run-tests', to: 'implement', maxAttempts: 3, counter: 'loops/build.n7.count', onExhausted: 'halt' }]);
    expect(build.steps.find((s) => s.id === 'implement')).toMatchObject({ depth: 1, agent: 'owner' });
    expect(new RegExp(must(build.steps.find((s) => s.id === 'implement'), 'build.steps.find((s) => s.id === \'implement\')').reportLine).test('REPORT implement-2 DONE branch=worktree-x')).toBe(true);
    expect(manifest.scripts.map((x) => [x.name, x.runtime])).toEqual([['run-tests', 'bash'], ['diff-stat', 'bash'], ['spec-lint', 'node'], ['no-main-branch', 'bash']]);
    expect(must(manifest.artifacts.find((a) => a.name === 'task-list'), 'manifest.artifacts.find((a) => a.name === \'task-list\')').items).toBe('^- T[0-9]+:');
    expect(new RegExp(must(build.steps.find((s) => s.id === 'run-tests'), 'build.steps.find((s) => s.id === \'run-tests\')').reportLine).test('VERDICT FAIL build.run-tests exit=1')).toBe(true);
    const ship = must(manifest.workflows.find((w) => w.id === 'ship'), 'manifest.workflows.find((w) => w.id === \'ship\')');
    expect(ship.gates.map((g) => g.decisions)).toEqual([
      [{ decision: 'approve', connection: 'r3', to: 'plan', advances: true }, { decision: 'reject', connection: 'r4', to: 'spec', advances: false }],
      [{ decision: 'approve', connection: 'r10', to: 'done', advances: true }, { decision: 'reject', connection: 'r11', to: 'build', advances: false }],
    ]);
    for (const s of manifest.workflows.flatMap((w) => w.steps)) {
      if (s.script) expect(tree.files.some((f) => f.target === s.script), s.script).toBe(true);
    }
    expect(manifest.params).toEqual([{ name: 'test_command', default: 'npm test', workflows: ['ship', 'build'] }]);
  });

  it('a multi-word gate decision ("not-merged") validates, compiles and lands in the manifest and the GATE line', () => {
    const f = load('pad-like/workflow.json');
    const ship = must(f.workflows.find((w) => w.id === 'ship'), 'f.workflows.find((w) => w.id === \'ship\')');
    const gate = must(ship.steps.find((s) => s.id === 'approve-change'), 'ship.steps.find((s) => s.id === \'approve-change\')');
    if (gate.kind !== 'gate') throw new Error('approve-change is not a gate');
    gate.decisions = ['merged', 'not-merged'];
    for (const c of ship.connections) {
      if (c.from.step !== 'approve-change') continue;
      c.from.port = c.from.port === 'approve' ? 'merged' : 'not-merged';
    }
    expect(validate(f).filter((d) => d.level === 'error')).toEqual([]);
    const { manifest } = run(f);
    const g = must(must(manifest.workflows.find((w) => w.id === 'ship'), 'manifest.workflows.find((w) => w.id === \'ship\')').gates.find((x) => x.step === 'approve-change'), 'manifest.workflows.find((w) => w.id === \'ship\').gates.find((x) => x.step === ...');
    expect(g.decisions).toEqual([
      { decision: 'merged', connection: 'r10', to: 'done', advances: true },
      { decision: 'not-merged', connection: 'r11', to: 'build', advances: false },
    ]);
    const line = must(must(manifest.workflows.find((w) => w.id === 'ship'), 'manifest.workflows.find((w) => w.id === \'ship\')').steps.find((s) => s.id === 'approve-change'), 'manifest.workflows.find((w) => w.id === \'ship\').steps.find((s) => s.id === \'a...').reportLine;
    expect(new RegExp(line).test('GATE ship.approve-change not-merged')).toBe(true);
    expect(new RegExp(line).test('GATE ship.approve-change not')).toBe(false);
    // a bad decision name is refused by the schema, with the same rule as port names
    gate.decisions = ['Not Merged', 'merged'];
    expect(validate(f).some((d) => d.rule === 'S0' && /decision name/.test(d.message))).toBe(true);
  });

  it('writes a settings fragment with the agents\' permissions and nothing the platform grants itself (ADR-0042)', () => {
    const { tree, manifest } = run();
    const s = JSON.parse(file(tree.files, 'payload/settings.json').content) as { permissions: Record<string, string[]>; worktree: unknown };
    const allow = must(s.permissions['allow'], 's.permissions[\'allow\']');
    for (const sc of manifest.scripts) expect(allow.join(' ')).not.toContain(sc.file);
    // every allow rule is one an agent of the workflow declares
    const declared = load('pad-like/workflow.json').library.agents.flatMap((a) => a.permissions?.allow ?? []);
    for (const r of allow) expect(declared, r).toContain(r);
    expect(allow.join(' ')).not.toMatch(/fb\.sh|git branch|git merge/);
    expect(s.permissions['allow']).toContain('Bash(git commit *)');
    expect(s.permissions['deny']).toEqual(['Edit(.flowbench/**)', 'Write(.flowbench/**)', 'Bash(git push *)']);
    expect(manifest.permissions.deny).toEqual(s.permissions['deny']);
    expect(s.worktree).toEqual({ baseRef: 'head' });
    expect(manifest.permissions.allow).toEqual(s.permissions['allow']);
  });

  it('bakes compile params in; scripts read target params with fb.sh config', () => {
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
    expect(lock['treeHash']).toBe(hashOf(tree.files.filter((f) => f.path !== 'harness.lock.json')));
    const origins = JSON.parse(file(tree.files, 'origins.json').content) as Record<string, unknown>;
    for (const f of tree.files) {
      if (f.path === 'origins.json' || f.sources.every((o) => o.kind === 'kit')) expect(origins[f.path]).toBeUndefined();
      else expect(origins[f.path], f.path).toEqual(f.lines);
    }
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
    expect(paths).toContain('payload/claude/skills/fb-write-plan/SKILL.md');
    expect(front(file(tree.files, 'payload/claude/agents/fb-planner.md').content)['skills']).toEqual(['fb-write-plan']);
  });

  it('compiles v2 and changes only what the change touches', () => {
    const a = run().tree;
    const b = run(load('pad-like/workflow.v2.json')).tree;
    const changed = b.files.filter((f) => a.files.find((x) => x.path === f.path)?.sha256 !== f.sha256).map((f) => f.path);
    expect(changed).toContain('payload/claude/agents/spec-writer.md');
    expect(changed).toContain('payload/flowbench/workflow.json');
    expect(changed).not.toContain('payload/claude/agents/owner.md');
    expect(b.files.map((f) => f.path)).not.toContain('payload/flowbench/scripts/spec-lint.py');
  });
});

/** Review round 1 (docs/review/round-1.md): the compiled harness follows the fb.sh v2 contract. */
describe('compile · review round 1', () => {

  it('shows install as a plan and --apply as the write (finding 17)', () => {
    const readme = file(run().tree.files, 'README.md').content;
    expect(readme).toContain('./install.sh /path/to/repo             # show the plan');
    expect(readme).toContain('./install.sh /path/to/repo --apply');
    expect(readme).not.toContain('--dry-run');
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

  it('denies edits to the harness files the engine runs, with or without worktree agents (2, 6)', () => {
    const s = JSON.parse(file(run().tree.files, 'payload/settings.json').content) as { permissions: Record<string, string[]> };
    for (const r of ['Edit(.flowbench/**)', 'Write(.flowbench/**)']) expect(s.permissions['deny']).toContain(r);
    const f = load('pad-like/workflow.json');
    for (const a of f.library.agents) delete a.workspace;
    const t = JSON.parse(file(run(f).tree.files, 'payload/settings.json').content) as { permissions: Record<string, string[]> };
    expect(t.permissions['deny']).toContain('Edit(.flowbench/**)');
  });

});

describe('started workflows and sub-workflows', () => {
  it('gives every started workflow its own command; one people start can also run as a block', () => {
    const f = load('pad-like/workflow.json');
    const sub = must(f.workflows[1], 'f.workflows[1]');
    const t = sub.steps.find((s) => s.kind === 'trigger') as { on: string; command?: string; id: string };
    t.on = 'manual';
    t.command = 'build-alone';
    const r = run(f);
    const entries = r.manifest.entries.map((e) => [e.command, e.workflow]);
    expect(entries).toContainEqual(['/' + (f.harness.namespace ?? '') + 'build-alone', sub.id]);
    expect(entries.length).toBe(2);
  });
});

describe('copies of a nested workflow', () => {
  // The build block runs once per task: the engine walks one copy per item.
  const f = load('pad-like/workflow.json') as unknown as { workflows: Array<{ id: string; connections: Array<Record<string, unknown>> }> };
  const c = must(must(f.workflows.find((w) => w.id === 'ship'), 'f.workflows.find((w) => w.id === \'ship\')').connections.find((x) => x['id'] === 'r6'), 'f.workflows.find((w) => w.id === \'ship\').connections.find((x) => x[\'id\'] === ...');
  Object.assign(c, { kind: 'dispatch', forEach: 'tasks', fanOut: 3 });
  const res = compile(f, opts);
  it('compiles', () => { expect(res.ok, JSON.stringify(res.diagnostics)).toBe(true); });
});
