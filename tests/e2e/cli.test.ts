/**
 * e2e CLI (01-goal SC5–SC8, 04-architecture §9): the built `flowbench` dresses throwaway git
 * repos that already have their own .claude/settings.json and CLAUDE.md.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { installEngine, readHarness } from '@flowbench/kit/node';
import { ENGINE } from '@flowbench/kit';
import { zipTree } from '../../apps/web/src/export/zip.js';
import {
  FIXTURE,
  ROOT,
  FIXTURE_V2,
  USER_CLAUDE_MD,
  USER_SETTINGS,
  actionsOf,
  commit,
  dirHash,
  fb,
  fbJson,
  git,
  read,
  sh,
  tmp,
  userRepo,
} from './helpers.js';

interface Plan {
  steps: Array<{ path: string; action: string; policy: string }>;
  summary: Record<string, number>;
  blockers: string[];
}

const SPEC_WRITER = '.claude/agents/spec-writer.md';
const PLAN_JOB = '.flowbench/jobs/ship/plan.md';
const SETTINGS = '.claude/settings.json';
const LOCK = '.flowbench/lock.json';
const FB_SH = '.flowbench/bin/fb.sh';

let v1 = '';
let v2 = '';
let v1Hash = '';

beforeAll(() => {
  v1 = join(tmp('h1'), 'harness');
  v2 = join(tmp('h2'), 'harness');
  const a = fbJson<{ ok: boolean; hash: string }>('compile', FIXTURE, '--out', v1);
  const b = fbJson<{ ok: boolean }>('compile', FIXTURE_V2, '--out', v2);
  expect(a.code).toBe(0);
  expect(b.code).toBe(0);
  v1Hash = a.json.hash;
});

/** The engine, kept outside the test repos (the app puts it in .work/engine/, docs/engine.md; these
 *  tests compare whole trees after an undress, so it stays out of them). */
let ENGINE_FILE = '';
const engineFile = (): string => {
  if (!ENGINE_FILE) {
    const d = tmp('engine');
    mkdirSync(d, { recursive: true });
    ENGINE_FILE = join(d, 'fb.sh');
    writeFileSync(ENGINE_FILE, ENGINE.content, { mode: 0o755 });
  }
  return ENGINE_FILE;
};
/** fb.sh preflight on `repo`'s harness, run by the engine as the app runs it. */
const preflight = (repo: string) => sh(repo, 'bash', [engineFile(), 'preflight'], { FLOWBENCH_HARNESS: join(repo, '.flowbench') });
const dress = (h: string, repo: string, ...flags: string[]) => fbJson<Plan>('dress', h, repo, '--apply', ...flags);
const undress = (repo: string, ...flags: string[]) => fbJson<Plan>('undress', repo, '--apply', ...flags);
const status = (repo: string) => git(repo, 'status', '--porcelain', '--untracked-files=all');
/** Files git does not know (ignored ones included): an undress must leave none behind. */
const strays = (repo: string) => git(repo, 'ls-files', '--others');

describe('compile', () => {
  it('writes a tree whose bytes hash to the reported FileTree.hash (SC2)', () => {
    expect(dirHash(v1)).toBe(v1Hash);
    const again = join(tmp('h1b'), 'harness');
    expect(fbJson<{ hash: string }>('compile', FIXTURE, '--out', again).json.hash).toBe(v1Hash);
    expect(dirHash(again)).toBe(v1Hash);
  });
});

describe('SC5 dress', () => {
  it('a dry run writes nothing', () => {
    const { dir } = userRepo();
    const r = fbJson<Plan>('dress', v1, dir);
    expect(r.code).toBe(0);
    expect(r.json.summary.create).toBeGreaterThan(10);
    expect(status(dir)).toBe('');
  });

  it('creates the payload, keeps every pre-existing rule and line, adds one block, writes the lock last; PREFLIGHT OK', () => {
    const { dir } = userRepo();
    const r = dress(v1, dir);
    expect(r.code, JSON.stringify(r.json.blockers)).toBe(0);
    const acts = actionsOf(r.json);
    expect(acts[SETTINGS]).toBe('update');
    expect(acts['CLAUDE.md']).toBe('update');

    // payload: every managed and once file the plan created is there; scripts are executable
    const created = r.json.steps.filter((s) => s.action === 'create').map((s) => s.path);
    for (const p of created) expect(existsSync(join(dir, p)), p).toBe(true);
    expect(created).toContain('.claude/agents/planner.md');
    expect(created).toContain('.claude/skills/ship/SKILL.md');
    if (process.platform !== 'win32') expect(statSync(join(dir, FB_SH)).mode & 0o111).not.toBe(0);

    // settings.json: the user's rules first and unchanged, ours added, their scalars kept
    const user = JSON.parse(USER_SETTINGS);
    const now = JSON.parse(read(dir, SETTINGS));
    expect(now.permissions.allow.slice(0, user.permissions.allow.length)).toEqual(user.permissions.allow);
    for (const d of user.permissions.deny) expect(now.permissions.deny).toContain(d);
    expect(now.model).toBe('sonnet');
    expect(now.permissions.allow.length).toBeGreaterThan(user.permissions.allow.length);

    // CLAUDE.md: the user's text first, untouched, then exactly one marked block
    const md = read(dir, 'CLAUDE.md');
    expect(md.startsWith(USER_CLAUDE_MD)).toBe(true);
    expect(md.match(/<!-- flowbench:begin/g)).toHaveLength(1);
    expect(md.match(/<!-- flowbench:end/g)).toHaveLength(1);

    // the lock is written last: no file of the dress is newer than it
    const lockTime = statSync(join(dir, LOCK)).mtimeMs;
    for (const s of r.json.steps.filter((x) => ['create', 'update', 'merge'].includes(x.action)))
      expect(statSync(join(dir, s.path)).mtimeMs, s.path).toBeLessThanOrEqual(lockTime);

    // a run needs the harness committed (worktrees only see committed files)
    expect(preflight(dir).out).toMatch(/^PREFLIGHT FAILED 1$/m);
    commit(dir, 'dressed');
    const pf = preflight(dir);
    expect(pf.code, pf.out + pf.err).toBe(0);
    expect(pf.out).toMatch(/^PREFLIGHT OK$/m);
  });

  it('a file of yours where the harness writes one: the harness version goes beside it, and preflight fails until you merge', () => {
    const { dir } = userRepo();
    const mine = '---\nname: spec-writer\ndescription: my own\n---\nMine.\n';
    mkdirSync(join(dir, '.claude/agents'), { recursive: true });
    writeFileSync(join(dir, SPEC_WRITER), mine);
    commit(dir, 'my own agent');

    const human = fb('dress', v1, dir, '--apply');
    expect(human.code).toBe(1); // a conflict exits 1
    expect(human.out).toMatch(new RegExp(`CONFLICT\\s+${SPEC_WRITER.replace(/[.]/g, '\\.')}`));
    expect(human.out).toMatch(/merge each <path>\.flowbench-new by hand, then delete it\./);
    expect(read(dir, SPEC_WRITER)).toBe(mine);
    expect(read(dir, SPEC_WRITER + '.flowbench-new')).toBe(read(v1, 'payload/claude/agents/spec-writer.md'));

    commit(dir, 'dressed');
    const pf = preflight(dir);
    expect(pf.code).toBe(1);
    expect(pf.out).toMatch(/^FAIL {2}conflict: \.claude\/agents\/spec-writer\.md is still yours/m);
    expect(pf.out).toMatch(/^PREFLIGHT FAILED 1$/m);
    expect(fb('doctor', dir).code).toBe(1);

    // resolved: take the harness version, delete the companion
    writeFileSync(join(dir, SPEC_WRITER), read(dir, SPEC_WRITER + '.flowbench-new'));
    rmSync(join(dir, SPEC_WRITER + '.flowbench-new'));
    expect(dress(v1, dir).code).toBe(0);
    commit(dir, 'merged');
    expect(preflight(dir).out).toMatch(/^PREFLIGHT OK$/m);
  });
});

describe('SC6 idempotent', () => {
  it('a second dress reports 0 changes and git status stays empty', () => {
    const { dir } = userRepo();
    dress(v1, dir);
    commit(dir, 'dressed');
    const r = dress(v1, dir);
    expect(r.code).toBe(0);
    const s = r.json.summary;
    expect(s.create + s.update + s.merge + s.delete + s.backup + s.conflict).toBe(0);
    expect(fb('dress', v1, dir, '--apply').out).toMatch(/Nothing to do/);
    expect(status(dir)).toBe('');
  });
});

describe('SC7 upgrade v1 → v2', () => {
  it('an edited managed file merges; untouched files update; a dropped file is deleted', () => {
    const { dir } = userRepo();
    dress(v1, dir);
    commit(dir, 'dressed v1');
    const mine = read(dir, SPEC_WRITER) + '\nAlways link the ticket at the top of the spec.\n';
    writeFileSync(join(dir, SPEC_WRITER), mine);
    commit(dir, 'my spec-writer tweak');

    const r = dress(v2, dir);
    expect(r.code, JSON.stringify(r.json.blockers)).toBe(0);
    const acts = actionsOf(r.json);
    expect(acts[SPEC_WRITER]).toBe('merge');
    const merged = read(dir, SPEC_WRITER);
    expect(merged).toContain('Always link the ticket at the top of the spec.'); // mine
    expect(merged).toContain('Keep a spec under two pages'); // v2's
    expect(acts[PLAN_JOB]).toBe('update');
    expect(read(dir, PLAN_JOB)).toBe(read(v2, 'payload/flowbench/jobs/ship/plan.md'));
    expect(acts['.flowbench/scripts/spec-lint.mjs']).toBe('delete');
    expect(existsSync(join(dir, '.flowbench/scripts/spec-lint.mjs'))).toBe(false);
    commit(dir, 'dressed v2');
    expect(preflight(dir).out).toMatch(/^PREFLIGHT OK$/m);
  });

  it('an edit on the lines v2 changes is a conflict with <file>.flowbench-new, never a silent overwrite', () => {
    const { dir } = userRepo();
    dress(v1, dir);
    commit(dir, 'dressed v1');
    const before = read(dir, PLAN_JOB);
    const mine = before.replace('Use the write-plan skill.', 'Use the write-plan skill. Keep tasks small.');
    expect(mine).not.toBe(before);
    writeFileSync(join(dir, PLAN_JOB), mine);
    commit(dir, 'my plan tweak');

    const r = dress(v2, dir);
    expect(r.code).toBe(1); // conflicts exit 1
    const acts = actionsOf(r.json);
    expect(acts[PLAN_JOB]).toBe('conflict');
    expect(read(dir, PLAN_JOB)).toBe(mine);
    expect(read(dir, PLAN_JOB + '.flowbench-new')).toBe(read(v2, 'payload/flowbench/jobs/ship/plan.md'));
    expect(acts['.claude/agents/test-designer.md'] ?? 'skip').toMatch(/skip|update/);
  });
});

describe('SC8 undress', () => {
  it('returns the repo to its pre-dress commit byte for byte (settings.json format included)', () => {
    const { dir, pre } = userRepo();
    dress(v1, dir);
    commit(dir, 'dressed');
    const r = undress(dir);
    expect(r.code).toBe(0);
    expect(git(dir, 'diff', pre, '--stat')).toBe('');
    expect(strays(dir)).toBe('');
    expect(read(dir, SETTINGS)).toBe(USER_SETTINGS);
    expect(read(dir, 'CLAUDE.md')).toBe(USER_CLAUDE_MD);
    expect(existsSync(join(dir, '.claude/flowbench.base'))).toBe(false);
    expect(existsSync(join(dir, '.flowbench/base'))).toBe(false);
  });

  it('after a v1 → v2 upgrade, only the file the user edited is reported and kept', () => {
    const { dir, pre } = userRepo();
    dress(v1, dir);
    commit(dir, 'dressed v1');
    writeFileSync(join(dir, SPEC_WRITER), read(dir, SPEC_WRITER) + '\nAlways link the ticket.\n');
    commit(dir, 'tweak');
    dress(v2, dir);
    commit(dir, 'dressed v2');
    const r = undress(dir);
    expect(r.code).toBe(0);
    expect(actionsOf(r.json)[SPEC_WRITER]).toBe('keep');
    expect(fb('undress', dir).out).toMatch(/not dressed/); // the lock is gone: nothing left to undo
    expect(git(dir, 'diff', pre, '--stat').trim()).toMatch(new RegExp(`^${SPEC_WRITER.replace(/\./g, '\\.')} .*\\n.*1 file changed`));
    expect(read(dir, SETTINGS)).toBe(USER_SETTINGS);
  });
});

describe('install.sh from an unzipped harness', () => {
  it('dresses with the zip the web app would download, and uninstall.sh undoes it', () => {
    const zipDir = tmp('zip');
    const zip = join(zipDir, 'ship.zip');
    writeFileSync(zip, zipTree(readHarness(v1)));
    const out = join(zipDir, 'ship');
    expect(sh(zipDir, 'unzip', ['-q', zip, '-d', out]).code).toBe(0);
    expect(dirHash(out)).toBe(v1Hash);
    if (process.platform !== 'win32') expect(statSync(join(out, 'install.sh')).mode & 0o111).not.toBe(0);

    const { dir, pre } = userRepo();
    const dry = sh(dir, 'bash', [join(out, 'install.sh'), dir]);
    expect(dry.code, dry.err).toBe(0);
    expect(dry.out).toMatch(/CREATE \.claude\/agents\/planner\.md/);
    expect(status(dir)).toBe('');
    const inst = sh(dir, 'bash', [join(out, 'install.sh'), dir, '--apply']);
    expect(inst.code, inst.out + inst.err).toBe(0);
    expect(JSON.parse(read(dir, LOCK)).harness.hash).toBe(v1Hash);
    commit(dir, 'dressed by install.sh');
    expect(preflight(dir).out).toMatch(/^PREFLIGHT OK$/m);

    const un = sh(dir, 'bash', [join(out, 'uninstall.sh'), dir, '--apply']);
    expect(un.code, un.out + un.err).toBe(0);
    expect(git(dir, 'diff', pre, '--stat')).toBe('');
    expect(strays(dir)).toBe('');
  });
});

describe('kit 0.3 → 0.4: the runtime moves from .claude/flowbench/ to .flowbench/', () => {
  // fixtures/legacy-0.3: `before/` is a repo before any dress; `dressed/` is the same repo dressed
  // with pad-like by kit 0.3 (lock .claude/flowbench.lock.json, runtime and base copies under
  // .claude/flowbench/, config.env there with test_command=npm test).
  const LEGACY = join(ROOT, 'fixtures/legacy-0.3');
  const copyTree = (from: string, to: string) => cpSync(from, to, { recursive: true });

  it('the next dress moves everything, keeps config.env, and an undress then gives the pre-dress commit back', () => {
    const repo = tmp('legacy');
    git(repo, 'init', '-q');
    copyTree(join(LEGACY, 'before'), repo);
    const pre = commit(repo, 'before');
    copyTree(join(LEGACY, 'dressed'), repo);
    commit(repo, 'dressed with kit 0.3');
    const legacyConfig = read(repo, '.claude/flowbench/config.env');

    const up = dress(v1, repo);
    expect(up.code, JSON.stringify(up.json.blockers)).toBe(0);
    const act = actionsOf(up.json);
    expect(act['.claude/flowbench/bin/fb.sh']).toBe('delete');
    expect(act['.claude/flowbench/config.env']).toBe('delete');
    expect(act['.flowbench/config.env']).toBe('create');
    expect(act[FB_SH]).toBe('create');
    expect(read(repo, '.flowbench/config.env')).toBe(legacyConfig);
    expect(existsSync(join(repo, '.claude/flowbench'))).toBe(false);
    expect(existsSync(join(repo, '.claude/flowbench.lock.json'))).toBe(false);
    expect(existsSync(join(repo, LOCK))).toBe(true);
    const settings = JSON.parse(read(repo, SETTINGS)) as { permissions: { deny: string[]; allow: string[] } };
    expect(settings.permissions.deny).toContain('Edit(.flowbench/**)');
    expect(settings.permissions.deny).not.toContain('Edit(.claude/flowbench/**)');
    expect(settings.permissions.allow).toContain('Bash(bash .flowbench/bin/fb.sh *)');
    expect(settings.permissions.allow).not.toContain('Bash(bash .claude/flowbench/bin/fb.sh *)');
    expect(read(repo, 'CLAUDE.md')).toContain('bash .flowbench/bin/fb.sh preflight');
    commit(repo, 'upgraded');
    expect(preflight(repo).out.trim().split('\n').at(-1)).toBe('PREFLIGHT OK');
    expect(dress(v1, repo).json.summary.create + dress(v1, repo).json.summary.update).toBe(0);
    expect(status(repo)).toBe('');

    expect(undress(repo).code).toBe(0);
    commit(repo, 'undressed');
    expect(git(repo, 'diff', '--stat', pre, 'HEAD')).toBe('');
    expect(strays(repo)).toBe('');
  });

  it('a repo still dressed by kit 0.3 undresses clean with the new CLI', () => {
    const repo = tmp('legacy-undress');
    git(repo, 'init', '-q');
    copyTree(join(LEGACY, 'before'), repo);
    const pre = commit(repo, 'before');
    copyTree(join(LEGACY, 'dressed'), repo);
    commit(repo, 'dressed with kit 0.3');
    expect(undress(repo).code).toBe(0);
    commit(repo, 'undressed');
    expect(git(repo, 'diff', '--stat', pre, 'HEAD')).toBe('');
    expect(strays(repo)).toBe('');
  });
});

describe('dress with several targets', () => {
  const MULTI = join(ROOT, 'fixtures/pad-like/workflow.targets.json');
  const USER_AGENTS_MD = '# Agents\n\nUse pnpm.\n';
  const USER_CODEX_TOML = '[features]\nweb_search = true\n';
  const files = (repo: string) => git(repo, 'ls-files').trim().split('\n').sort();

  it('dresses both, re-dresses as a no-op, drops codex cleanly and undresses to the pre-dress commit', () => {
    const { dir } = userRepo();
    writeFileSync(join(dir, 'AGENTS.md'), USER_AGENTS_MD);
    mkdirSync(join(dir, '.codex'));
    writeFileSync(join(dir, '.codex/config.toml'), USER_CODEX_TOML);
    const pre = commit(dir, 'agents.md and codex config');

    const both = dress(MULTI, dir, '--target', 'claude,codex');
    expect(both.code, JSON.stringify(both.json.blockers)).toBe(0);
    expect(read(dir, 'AGENTS.md').startsWith(USER_AGENTS_MD)).toBe(true);
    expect(read(dir, 'AGENTS.md')).toContain('<!-- flowbench:begin ship -->');
    expect(read(dir, 'CLAUDE.md').startsWith(USER_CLAUDE_MD)).toBe(true);
    expect(read(dir, 'CLAUDE.md')).toContain('<!-- flowbench:begin ship -->');
    expect(read(dir, '.codex/config.toml')).toBe(USER_CODEX_TOML);
    expect(JSON.parse(read(dir, '.codex/hooks.json'))).toHaveProperty('hooks.PreToolUse');
    expect(existsSync(join(dir, '.codex/rules/flowbench.rules'))).toBe(true);
    expect(existsSync(join(dir, '.flowbench/targets/codex/launch.sh'))).toBe(true);
    const lock = JSON.parse(read(dir, LOCK)) as { targets: string[]; files: Array<{ path: string; owner: string }>; merges: Array<{ path: string; owner: string }> };
    expect(lock.targets).toEqual(['claude', 'codex']);
    const owner = Object.fromEntries(lock.files.map((f) => [f.path, f.owner]));
    expect(owner['.claude/agents/spec-writer.md']).toBe('claude');
    expect(owner['.codex/rules/flowbench.rules']).toBe('codex');
    expect(owner['.agents/skills/ship/agents/openai.yaml']).toBe('codex');
    expect(owner['.agents/skills/ship/SKILL.md']).toBe('shared');
    expect(owner[FB_SH]).toBe('shared');
    expect(lock.merges.map((m) => `${m.path}:${m.owner}`)).toEqual(['.claude/settings.json:claude', '.codex/hooks.json:codex', 'AGENTS.md:shared', 'CLAUDE.md:claude']);
    commit(dir, 'dressed for claude and codex');
    expect(preflight(dir).out.trim().split('\n').at(-1)).toBe('PREFLIGHT OK');

    const again = dress(MULTI, dir, '--target', 'claude,codex');
    expect(again.json.summary.create + again.json.summary.update + again.json.summary.delete).toBe(0);
    expect(status(dir)).toBe('');

    const one = dress(MULTI, dir, '--target', 'claude');
    expect(one.code, JSON.stringify(one.json.blockers)).toBe(0);
    commit(dir, 'claude only');
    expect(files(dir).filter((p) => p.startsWith('.codex/') || p.startsWith('.agents/') || p.startsWith('.flowbench/targets/') || p.startsWith('.flowbench/agents/'))).toEqual(['.codex/config.toml']);
    expect(read(dir, '.codex/config.toml')).toBe(USER_CODEX_TOML);
    expect(read(dir, 'AGENTS.md')).toBe(USER_AGENTS_MD);
    expect((JSON.parse(read(dir, LOCK)) as { targets: string[] }).targets).toEqual(['claude']);

    expect(undress(dir).code).toBe(0);
    commit(dir, 'undressed');
    expect(git(dir, 'diff', '--stat', pre, 'HEAD')).toBe('');
    expect(strays(dir)).toBe('');
  });

  it.each([['codex'], ['pi']])('with a stub %s on PATH, fb.sh dispatch takes a run to done', (target) => {
    // a two-step workflow: an agent step, then the End
    const wf = JSON.parse(read(ROOT, 'fixtures/invalid/c2-loop-without-max-attempts.json')) as {
      harness: Record<string, unknown>;
      workflows: Array<{ steps: Array<{ id: string; doneWhen?: unknown }>; connections: Array<{ id: string; from: { step: string }; to: { step: string; port?: string } }> }>;
    };
    const w = wf.workflows[0]!;
    w.steps = w.steps.filter((s) => s.id !== 'approve');
    for (const s of w.steps) delete s.doneWhen;
    w.connections = [w.connections[0]!, { id: 'c2', kind: 'handoff', from: { step: 'plan', port: 'plan' }, to: { step: 'done', port: 'plan' } } as never];
    wf.harness.targets = [{ id: target, models: { sonnet: target === 'codex' ? 'gpt-5.5' : 'anthropic/claude-sonnet-4-5' } }];
    const src = join(tmp('wf'), 'workflow.json');
    writeFileSync(src, JSON.stringify(wf, null, 2));
    const { dir } = userRepo();
    const d = dress(src, dir);
    expect(d.code, JSON.stringify(d.json)).toBe(0);
    commit(dir, `dressed for ${target}`);
    const bin = tmp('bin');
    const stub =
      target === 'codex'
        ? '#!/usr/bin/env bash\no=""; prev=""\nfor a in "$@"; do [ "$prev" = -o ] && o="$a"; prev="$a"; done\ncat >/dev/null\necho \'{"type":"thread.started","thread_id":"t1"}\'\ninst="${FLOWBENCH_STEP#*.}"\nprintf \'REPORT %s DONE\\n\' "$inst" >"$o"\n'
        : '#!/usr/bin/env bash\ninst="${FLOWBENCH_STEP#*.}"\nprintf \'Done.\\nREPORT %s DONE\\n\' "$inst"\n';
    writeFileSync(join(bin, target), stub, { mode: 0o755 });
    const env = { ...process.env, PATH: `${bin}${process.platform === 'win32' ? ';' : ':'}${process.env.PATH ?? ''}` };
    installEngine(dir);
    const fbsh = (...a: string[]) => spawnSync('bash', [FB_SH, ...a], { cwd: dir, encoding: 'utf8', env });
    const start = fbsh('run-start', 'start');
    const id = start.stdout.trim().split('\n').at(-1)!.split(' ')[1]!;
    expect(start.stdout).toMatch(/RUN \S+/);
    expect(fbsh('dispatch', id, 'ship.plan', 'planner', '.flowbench/jobs/ship/plan.md').stdout.trim()).toBe('REPORT plan DONE');
    expect(fbsh('step', id, 'ship.plan', 'done').status).toBe(0);
    expect(fbsh('step', id, 'ship.done', 'done').status).toBe(0);
    expect(fbsh('state', id).stdout).toContain('STEP ship.done done');
    // a finished run is not resumed
    expect(fbsh('run-start', 'start').stdout.trim().split('\n').at(-1)).toMatch(/^RUN /);
  });
});
