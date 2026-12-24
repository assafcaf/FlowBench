import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { commandOf, run } from '../src/main.js';
import { ENGINE } from '@flowbench/kit';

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
    expect(bad.out[1]).toMatch(/^ERROR {3}C2 .*no limit on tries/);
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

describe('the suggested way of working', () => {
  it('compile --way-of-working adds the skill; a compiled folder does not take it', () => {
    const H = join(TMP, 'harness-way');
    expect(fb('compile', WF, '--out', H, '--way-of-working').code).toBe(0);
    expect(readFileSync(join(H, 'payload/claude/skills/way-of-working/SKILL.md'), 'utf8')).toContain('disable-model-invocation: true');
    const plain = join(TMP, 'harness-plain');
    expect(fb('compile', WF, '--out', plain).code).toBe(0);
    expect(existsSync(join(plain, 'payload/claude/skills/way-of-working'))).toBe(false);
    const r = fb('diff', plain, WF, '--way-of-working');
    expect(r.code).toBe(2);
    expect(r.err.join(' ')).toMatch(/--way-of-working applies when compiling a workflow.json/);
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
      expect(statSync(join(H, 'payload/flowbench/bin/fb.sh')).mode & 0o111).not.toBe(0);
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
    expect(dry.out).not.toContain('UPDATE CLAUDE.md');
    expect(dry.out.at(-1)).toMatch(/^Dry run: nothing was written/);
    expect(git(REPO, 'status', '--porcelain')).toBe('');

    const applied = fb('dress', H, REPO, '--apply');
    expect(applied.code).toBe(0);
    // Commit first, then doctor: an uncommitted harness fails preflight.
    expect(applied.out.at(-1)).toMatch(/ Next: commit the new files .*, then check it with `flowbench doctor .+`\.$/);
    expect(readFileSync(join(REPO, 'CLAUDE.md'), 'utf8')).toBe('# Repo\n');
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

describe('doctor', () => {
  it('names the dressed targets, checks each CLI and runs fb.sh preflight', () => {
    const repo = join(TMP, 'doctor');
    mkdirSync(repo);
    git(repo, 'init', '-q');
    writeFileSync(join(repo, 'README.md'), '# r\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'init');
    expect(fb('doctor', repo)).toMatchObject({ code: 1, err: [expect.stringMatching(/is not dressed/)] });
    expect(fb('dress', join(ROOT, 'fixtures/pad-like/workflow.targets.json'), repo, '--target', 'pi', '--apply', '--set', 'test_command=npm test').code).toBe(0);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'dressed');
    const bin = join(TMP, 'doctor-bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'pi'), '#!/bin/sh\necho 1.7.0\n', { mode: 0o755 });
    const path = process.env.PATH;
    if (process.platform !== 'win32') process.env.PATH = `${bin}:${path ?? ''}`;
    try {
      const r = fb('doctor', repo, '--json');
      const v = JSON.parse(r.out.join('\n')) as { ok: boolean; targets: string[]; clis: Array<{ target: string; ok: boolean; version?: string }>; preflight: { ok: boolean } };
      expect(v.targets).toEqual(['pi']);
      expect(v.preflight.ok).toBe(true);
      if (process.platform !== 'win32') {
        expect(v.clis).toEqual([expect.objectContaining({ target: 'pi', ok: true, version: '1.7.0' })]);
        expect(r.code).toBe(0);
        expect(fb('doctor', repo).out.slice(0, 2)).toEqual(['Dressed for: pi', `ok    pi: pi 1.7.0`]);
      }
    } finally {
      process.env.PATH = path;
    }
  }, 60_000); // git + dress + bash preflight: slow on Windows CI
});

describe('run (docs/engine.md)', () => {
  it("puts this FlowBench's engine in a dressed repo, which its entry point then uses", () => {
    const repo = join(TMP, 'run');
    mkdirSync(repo);
    git(repo, 'init', '-q');
    writeFileSync(join(repo, 'README.md'), '# r\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'init');
    expect(fb('run', repo)).toMatchObject({ code: 1, err: [expect.stringMatching(/is not dressed/)] });
    expect(fb('dress', join(ROOT, 'fixtures/pad-like/workflow.json'), repo, '--apply', '--set', 'test_command=npm test').code).toBe(0);
    expect(existsSync(join(repo, '.work/engine/fb.sh'))).toBe(false);
    const r = fb('run', repo);
    expect(r.code).toBe(0);
    expect(r.out[0]).toMatch(/^Run engine \d+\.\d+\.\d+ is in place: .*fb\.sh$/);
    expect(readFileSync(join(repo, '.work/engine/fb.sh'), 'utf8')).toBe(ENGINE.content);
    // the repo carries only the entry point, never the engine
    expect(readFileSync(join(repo, '.flowbench/bin/fb.sh'), 'utf8')).not.toContain('FB_KIT_VERSION');
    // a run itself starts on the engine service, not here
    expect(fb('run', repo, '/ship', 'a', 'note')).toMatchObject({ code: 1, err: [expect.stringMatching(/engine service now: start \/ship from the app's Run dialog, or with the MCP tool start_run\. Your input was not used\./)] });
  });
});

describe('flowbench run: the command as typed', () => {
  it('a command Git Bash turned into a Windows path is the command meant', () => {
    expect(commandOf('/mini')).toBe('/mini');
    expect(commandOf('mini')).toBe('mini');
    expect(commandOf('C:/Program Files/Git/mini')).toBe('/mini');
  });
});
