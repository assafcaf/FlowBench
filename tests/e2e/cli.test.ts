/**
 * e2e CLI (01-goal SC5–SC8, 04-architecture §9): the built `flowbench` dresses throwaway git
 * repos that already have their own .claude/settings.json and CLAUDE.md.
 */
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { readHarness } from '@flowbench/kit/node';
import { zipTree } from '../../apps/web/src/export/zip.js';
import {
  FIXTURE,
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
const PLAN_JOB = '.claude/flowbench/jobs/ship/plan.md';
const SETTINGS = '.claude/settings.json';
const LOCK = '.claude/flowbench.lock.json';
const FB_SH = '.claude/flowbench/bin/fb.sh';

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

const preflight = (repo: string) => sh(repo, 'bash', [FB_SH, 'preflight']);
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
    expect(read(dir, PLAN_JOB)).toBe(read(v2, 'payload/claude/flowbench/jobs/ship/plan.md'));
    expect(acts['.claude/flowbench/scripts/spec-lint.mjs']).toBe('delete');
    expect(existsSync(join(dir, '.claude/flowbench/scripts/spec-lint.mjs'))).toBe(false);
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
    expect(read(dir, PLAN_JOB + '.flowbench-new')).toBe(read(v2, 'payload/claude/flowbench/jobs/ship/plan.md'));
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
    expect(existsSync(join(dir, '.claude/flowbench/base'))).toBe(false);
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
