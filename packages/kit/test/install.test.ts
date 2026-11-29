/** install.sh / uninstall.sh / bin/dress.mjs on a compiled pad-like harness and a temp git repo. */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { KIT } from '../src/index.js';
import { cleanTemps, fb, git, gitRepo, harnessDir, run, writeFile } from './helpers.js';

afterAll(cleanTemps);

const USER_SETTINGS = JSON.stringify({ permissions: { allow: ['Bash(ls *)'] }, model: 'sonnet' }, null, 2) + '\n';
const USER_CLAUDE_MD = '# My project\n\nHouse rules.\n';

function target(): string {
  return gitRepo({ 'README.md': '# target\n', 'CLAUDE.md': USER_CLAUDE_MD, '.claude/settings.json': USER_SETTINGS, '.gitignore': 'node_modules/\n' });
}
const install = (h: string, t: string, ...args: string[]) => run('bash', [join(h, 'install.sh'), t, ...args], t);
const uninstall = (h: string, t: string, ...args: string[]) => run('bash', [join(h, 'uninstall.sh'), t, ...args], t);
const walk = (root: string, rel = ''): string[] =>
  readdirSync(join(root, rel)).flatMap((n) => {
    const r = rel ? `${rel}/${n}` : n;
    return statSync(join(root, r)).isDirectory() ? walk(root, r) : [r];
  });
const status = (t: string) => git(t, 'status', '--porcelain', '--untracked-files=all').out;

describe('install.sh', () => {
  const h = harnessDir();

  it('prints the plan and writes nothing without --apply', () => {
    const t = target();
    const r = install(h, t);
    expect(r.code).toBe(0);
    expect(r.lines).toContain('CREATE .claude/flowbench/bin/fb.sh');
    expect(r.lines).toContain('CREATE .claude/agents/planner.md');
    expect(r.lines).toContain('UPDATE .claude/settings.json');
    expect(r.lines).toContain('UPDATE CLAUDE.md');
    expect(r.lines).toContain('CREATE .claude/flowbench/config.env');
    expect(r.out).toMatch(/\+\d+ new · ~\d+ changed · -0 removed/);
    expect(r.last).toMatch(/^Dry run: nothing was written/);
    expect(status(t)).toBe('');
    expect(existsSync(join(t, '.claude/flowbench.lock.json'))).toBe(false);
  });

  it('--json prints the DressPlan', () => {
    const t = target();
    const r = install(h, t, '--json');
    const plan = JSON.parse(r.out) as { harness: { name: string }; steps: unknown[]; lock: { format: string } };
    expect(plan.harness.name).toBe('ship');
    expect(plan.lock.format).toBe('flowbench.lock/v1');
    expect(status(t)).toBe('');
  });

  it('--apply dresses: files, merged settings, CLAUDE.md block, lock; preflight passes; re-dress is a no-op', () => {
    const t = target();
    const r = install(h, t, '--apply', '--set', 'test_command=make test');
    expect(r.code, r.out + r.err).toBe(0);
    expect(r.last).toMatch(/^Dressed .* with ship 0\.1\.0\./);
    if (process.platform !== 'win32') {
      expect(statSync(join(t, '.claude/flowbench/bin/fb.sh')).mode & 0o111).not.toBe(0);
      expect(statSync(join(t, '.claude/flowbench/scripts/run-tests.sh')).mode & 0o111).not.toBe(0);
    }
    const settings = JSON.parse(readFileSync(join(t, '.claude/settings.json'), 'utf8')) as { model: string; permissions: { allow: string[]; deny: string[] } };
    expect(settings.model).toBe('sonnet');
    expect(settings.permissions.allow[0]).toBe('Bash(ls *)');
    expect(settings.permissions.allow).toContain('Bash(bash .claude/flowbench/bin/fb.sh *)');
    expect(settings.permissions.deny).toContain('Bash(git push *)');
    const md = readFileSync(join(t, 'CLAUDE.md'), 'utf8');
    expect(md.startsWith(USER_CLAUDE_MD)).toBe(true);
    expect(md).toContain('<!-- flowbench:begin ship -->');
    expect(readFileSync(join(t, '.gitignore'), 'utf8')).toBe('node_modules/\n.work/\n.claude/worktrees/\n*.flowbench-new\n');
    expect(readFileSync(join(t, '.claude/flowbench/config.env'), 'utf8')).toContain('test_command=make test\n');
    const lock = JSON.parse(readFileSync(join(t, '.claude/flowbench.lock.json'), 'utf8')) as { harness: { name: string; kitVersion: string } };
    expect(lock.harness.name).toBe('ship');
    expect(lock.harness.kitVersion).toBe(KIT.version);
    // base copies: under .claude/flowbench/base/ with a .base suffix, so no .md skill/agent copy
    expect(existsSync(join(t, '.claude/flowbench.base'))).toBe(false);
    expect(existsSync(join(t, '.claude/flowbench/base/.claude/flowbench/bin/fb.sh.base'))).toBe(true);
    expect(existsSync(join(t, '.claude/flowbench/base/.claude/settings.json.base'))).toBe(true);
    const baseFiles = walk(join(t, '.claude/flowbench/base'));
    expect(baseFiles.length).toBeGreaterThan(3);
    expect(baseFiles.filter((p) => !p.endsWith('.base'))).toEqual([]);
    expect(baseFiles.some((p) => p.startsWith('.claude/agents/'))).toBe(true);

    // an uncommitted harness fails preflight: worktrees would not see it
    const dirty = fb(t, 'preflight');
    expect(dirty.last, dirty.out).toBe('PREFLIGHT FAILED 1');
    expect(dirty.lines.find((l) => l.startsWith('FAIL'))).toMatch(/^FAIL {2}harness: \d+ harness files not committed .*commit the harness first/);

    git(t, 'add', '-A');
    git(t, 'commit', '-q', '-m', 'dress');
    const pf = fb(t, 'preflight');
    expect(pf.last, pf.out).toBe('PREFLIGHT OK');
    expect(pf.code).toBe(0);
    expect(fb(t, 'config', 'test_command').lines).toEqual(['make test']);
    const again = install(h, t, '--apply');
    expect(again.code).toBe(0);
    expect(again.last).toMatch(/^Nothing to do: .* already dressed with ship 0\.1\.0/);
    expect(status(t)).toBe('');
  });

  it('preflight counts what is broken', () => {
    const t = target();
    install(h, t, '--apply');
    writeFile(t, '.claude/flowbench/scripts/run-tests.sh', readFileSync(join(t, '.claude/flowbench/scripts/run-tests.sh'), 'utf8'), false);
    writeFile(t, '.claude/settings.json', USER_SETTINGS);
    writeFile(t, '.claude/flowbench/config.env', 'other=1\n');
    writeFile(t, '.claude/agents/planner.md', 'edited\n');
    const pf = fb(t, 'preflight');
    // 1 not executable + every permission + 1 param + the uncommitted harness
    const fails = pf.lines.filter((l) => l.startsWith('FAIL'));
    expect(pf.last, pf.out).toBe(`PREFLIGHT FAILED ${fails.length}`);
    expect(fails.filter((l) => l.startsWith('FAIL  permission:')).length).toBeGreaterThan(0);
    expect(fails.filter((l) => l.startsWith('FAIL  config:')).length).toBe(1);
    expect(fails.filter((l) => l.startsWith('FAIL  harness:')).length).toBe(1);
    expect(pf.code).toBe(1);
    if (process.platform !== 'win32') expect(pf.lines).toContain('FAIL  script .claude/flowbench/scripts/run-tests.sh is not executable. Run: chmod +x .claude/flowbench/scripts/run-tests.sh');
    expect(pf.lines).toContain('WARN  file .claude/agents/planner.md differs from the harness version (edited here)');
  });

  it('refuses a dirty target and a non-repo', () => {
    const t = target();
    writeFile(t, 'CLAUDE.md', USER_CLAUDE_MD + 'uncommitted\n');
    const r = install(h, t, '--apply');
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/BLOCKED CLAUDE\.md has uncommitted changes/);
    expect(r.out).toContain('Nothing was written.');
    expect(existsSync(join(t, '.claude/flowbench'))).toBe(false);
    expect(install(h, t, '--apply', '--allow-dirty').code).toBe(0);
  });

  it('uninstall.sh undresses back to the pre-dress commit', () => {
    const t = target();
    const before = git(t, 'rev-parse', 'HEAD').out.trim();
    install(h, t, '--apply');
    git(t, 'add', '-A');
    git(t, 'commit', '-q', '-m', 'dress');
    const dry = uninstall(h, t);
    expect(dry.code).toBe(0);
    expect(dry.lines).toContain('DELETE .claude/flowbench/bin/fb.sh');
    expect(dry.last).toMatch(/^Dry run/);
    const r = uninstall(h, t, '--apply');
    expect(r.code, r.out + r.err).toBe(0);
    expect(r.last).toMatch(/^Undressed /);
    expect(git(t, 'diff', '--stat', before).out).toBe('');
    expect(status(t).split('\n').filter((l) => l.startsWith('??'))).toEqual([]); // nothing left behind
    expect(existsSync(join(t, '.claude/flowbench'))).toBe(false);
    expect(existsSync(join(t, '.claude/flowbench.lock.json'))).toBe(false);
    expect(existsSync(join(t, '.claude/flowbench.base'))).toBe(false);
    expect(existsSync(join(t, '.claude/flowbench/base'))).toBe(false);
    expect(readFileSync(join(t, '.claude/settings.json'), 'utf8')).toBe(USER_SETTINGS);
    expect(readFileSync(join(t, 'CLAUDE.md'), 'utf8')).toBe(USER_CLAUDE_MD);
  });

  it('a usage error exits 2 with a clear message; unknown flags are refused, per script', () => {
    const t = target();
    const bogus = install(h, t, '--bogus');
    expect(bogus.code).toBe(2);
    expect(bogus.err).toMatch(/^install\.sh: unknown option "--bogus"\. It takes: --apply --dry-run --force --allow-dirty --no-git --json --set name=value\./);
    expect(install(h, t, '--aply').err).toMatch(/unknown option "--aply"/);
    expect(install(h, t, '-x').code).toBe(2);
    expect(install(h, t, 'a', 'b').err).toMatch(/^install\.sh: give one target repo, not 3: /);
    expect(install(h, t, '--set', 'novalue').err).toMatch(/--set needs name=value/);
    expect(install(h, t, '--set=test_command=make test', '--set', 'x=1').code).toBe(0);
    for (const flag of ['--set', '--allow-dirty', '--no-git', '--bogus']) {
      const r = uninstall(h, t, flag, ...(flag === '--set' ? ['x=1'] : []));
      expect(r.code, flag).toBe(2);
      expect(r.err).toMatch(new RegExp(`^uninstall\\.sh: unknown option "${flag}"`));
    }
    expect(status(t)).toBe('');
  });

  it('an older dress (base copies in .claude/flowbench.base/) moves them on the next dress and undresses clean', () => {
    const t = target();
    const before = git(t, 'rev-parse', 'HEAD').out.trim();
    install(h, t, '--apply');
    // turn it into a pre-0.2.0 layout
    const nb = join(t, '.claude/flowbench/base');
    for (const p of walk(nb)) {
      const to = join(t, '.claude/flowbench.base', p.slice(0, -'.base'.length));
      mkdirSync(dirname(to), { recursive: true });
      renameSync(join(nb, p), to);
    }
    rmSync(nb, { recursive: true });
    git(t, 'add', '-A');
    git(t, 'commit', '-q', '-m', 'old dress');
    const r = install(h, t, '--apply');
    expect(r.code, r.out + r.err).toBe(0);
    expect(existsSync(join(t, '.claude/flowbench.base'))).toBe(false);
    expect(existsSync(join(t, '.claude/flowbench/base/.claude/settings.json.base'))).toBe(true);
    expect(existsSync(join(t, '.claude/flowbench/base/.claude/flowbench/bin/fb.sh.base'))).toBe(true);
    git(t, 'add', '-A');
    git(t, 'commit', '-q', '-m', 'moved');
    expect(install(h, t, '--apply').last).toMatch(/^Nothing to do/);
    expect(uninstall(h, t, '--apply').code).toBe(0);
    expect(git(t, 'diff', '--stat', before).out).toBe('');
    expect(readFileSync(join(t, '.claude/settings.json'), 'utf8')).toBe(USER_SETTINGS);
    expect(existsSync(join(t, '.claude/flowbench'))).toBe(false);
  });
});
