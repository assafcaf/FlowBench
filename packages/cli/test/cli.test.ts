import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { run } from '../src/main.js';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const WF = join(ROOT, 'fixtures/pad-like/workflow.json');
const WF2 = join(ROOT, 'fixtures/pad-like/workflow.v2.json');
const TMP = mkdtempSync(join(tmpdir(), 'flowbench-cli-'));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

function fb(...argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = run(argv, { out: (l) => out.push(...l.split('\n')), err: (l) => err.push(...l.split('\n')) });
  return { code, out, err, first: out[0] ?? '' };
}

const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t.invalid', GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: GIT_ENV });

describe('validate', () => {
  it('0 for the fixture, 1 for an invalid one, 2 for usage', () => {
    expect(fb('validate', WF)).toMatchObject({ code: 0, first: `${WF}: valid, no problems.` });
    const bad = fb('validate', join(ROOT, 'fixtures/invalid/c2-loop-without-max-attempts.json'));
    expect(bad.code).toBe(1);
    expect(bad.out[1]).toMatch(/^ERROR {3}C2 .*max attempts/);
    expect(fb('validate').code).toBe(2);
    expect(fb('validate', join(TMP, 'nope.json'))).toMatchObject({ code: 2, err: [expect.stringMatching(/does not exist/)] });
  });

  it('--json prints Diagnostic[]; not-JSON is S0', () => {
    const p = join(TMP, 'broken.json');
    writeFileSync(p, '{ nope');
    const r = fb('validate', p, '--json');
    expect(r.code).toBe(1);
    const diags = JSON.parse(r.out.join('\n'));
    expect(diags[0]).toMatchObject({ rule: 'S0', level: 'error' });
  });
});

describe('compile → dress → undress', () => {
  const H = join(TMP, 'harness');
  const REPO = join(TMP, 'repo');

  it('compile writes the tree with exec bits and refuses a foreign folder', () => {
    const r = fb('compile', WF, '--out', H);
    expect(r.code).toBe(0);
    expect(r.first).toMatch(/^Compiled .* files\.$/);
    if (process.platform !== 'win32') {
      // Windows keeps no exec bit; readHarness takes modes from the harness there (kit modes.test.ts).
      expect(statSync(join(H, 'install.sh')).mode & 0o111).not.toBe(0);
      expect(statSync(join(H, 'payload/claude/flowbench/bin/fb.sh')).mode & 0o111).not.toBe(0);
      expect(statSync(join(H, 'README.md')).mode & 0o111).toBe(0);
    }
    expect(fb('compile', WF, '--out', H).code).toBe(0); // its own previous compile

    const foreign = join(TMP, 'foreign');
    mkdirSync(foreign);
    writeFileSync(join(foreign, 'notes.txt'), 'mine\n');
    const refused = fb('compile', WF, '--out', foreign);
    expect(refused.code).toBe(1);
    expect(refused.err[0]).toMatch(/not empty and has no harness.lock.json.*--force/);
    expect(fb('compile', WF, '--out', foreign, '--force').code).toBe(0);
    expect(readFileSync(join(foreign, 'notes.txt'), 'utf8')).toBe('mine\n');
  });

  it('a recompile removes files the new version no longer has', () => {
    const h2 = join(TMP, 'h2');
    fb('compile', WF, '--out', h2);
    const r = fb('compile', WF2, '--out', h2);
    expect(r.code).toBe(0);
    const d = fb('diff', WF2, h2);
    expect(d).toMatchObject({ code: 0, first: expect.stringMatching(/compile to the same harness/) });
  });

  it('diff: 0 same, 1 differs', () => {
    expect(fb('diff', WF, H).code).toBe(0);
    const d = fb('diff', WF, WF2);
    expect(d.code).toBe(1);
    expect(d.first).toMatch(/→ .*~\d+ changed/);
    expect(d.out.slice(1).every((l) => /^[+~-] /.test(l))).toBe(true);
  });

  it('dress is a dry run, --apply writes, a re-dress is a no-op, undress restores', () => {
    mkdirSync(join(REPO, '.claude'), { recursive: true });
    git(REPO, 'init', '-q');
    writeFileSync(join(REPO, 'CLAUDE.md'), '# Repo\n');
    writeFileSync(join(REPO, '.claude/settings.json'), '{\n  "model": "opus"\n}\n');
    git(REPO, 'add', '-A');
    git(REPO, 'commit', '-qm', 'init');

    const dry = fb('dress', H, REPO);
    expect(dry.code).toBe(0);
    expect(dry.first).toMatch(/^Dress .* with ship 0\.1\.0: \+\d+ new/);
    expect(dry.out).toContain('UPDATE CLAUDE.md');
    expect(dry.out.at(-1)).toMatch(/^Dry run: nothing was written/);
    expect(git(REPO, 'status', '--porcelain')).toBe('');

    expect(fb('dress', H, REPO, '--apply').code).toBe(0);
    expect(readFileSync(join(REPO, 'CLAUDE.md'), 'utf8')).toMatch(/flowbench:begin ship/);
    git(REPO, 'add', '-A');
    git(REPO, 'commit', '-qm', 'dressed');

    const again = fb('dress', WF, REPO, '--apply'); // the same harness, compiled in memory
    expect(again.code).toBe(0);
    expect(again.first).toMatch(/\+0 new · ~0 changed · -0 removed/);
    expect(again.out.at(-1)).toMatch(/^Nothing to do/);
    expect(git(REPO, 'status', '--porcelain')).toBe('');

    const plan = JSON.parse(fb('undress', REPO, '--json').out.join('\n'));
    expect(plan.summary.delete).toBeGreaterThan(0);
    expect(fb('undress', REPO, '--apply').code).toBe(0);
    expect(git(REPO, 'diff', '--stat', 'HEAD~1')).toBe('');
    expect(git(REPO, 'ls-files', '--others')).toBe('');
    expect(fb('undress', REPO).code).toBe(1); // not dressed any more
  });

  it('blockers exit 1 and write nothing', () => {
    const plain = join(TMP, 'plain');
    mkdirSync(plain);
    const r = fb('dress', H, plain, '--apply');
    expect(r.code).toBe(1);
    expect(r.out.some((l) => l.startsWith('BLOCKED ') && l.includes('git init'))).toBe(true);
    expect(r.out.at(-1)).toBe('Nothing was written.');
  });

  it('a workflow with errors cannot be dressed', () => {
    const r = fb('dress', join(ROOT, 'fixtures/invalid/c2-loop-without-max-attempts.json'), REPO);
    expect(r.code).toBe(1);
    expect(r.out[1]).toMatch(/^ERROR/);
  });
});
