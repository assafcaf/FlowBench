/** install.sh / uninstall.sh / bin/dress.mjs on a compiled pad-like harness and a temp git repo. */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { cleanTemps, fb, git, gitRepo, harnessDir, run, writeFile } from './helpers.js';

afterAll(cleanTemps);

const USER_SETTINGS = JSON.stringify({ permissions: { allow: ['Bash(ls *)'] }, model: 'sonnet' }, null, 2) + '\n';
const USER_CLAUDE_MD = '# My project\n\nHouse rules.\n';

function target(): string {
  return gitRepo({ 'README.md': '# target\n', 'CLAUDE.md': USER_CLAUDE_MD, '.claude/settings.json': USER_SETTINGS, '.gitignore': 'node_modules/\n' });
}
const install = (h: string, t: string, ...args: string[]) => run('bash', [join(h, 'install.sh'), t, ...args], t);
const uninstall = (h: string, t: string, ...args: string[]) => run('bash', [join(h, 'uninstall.sh'), t, ...args], t);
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
    expect(statSync(join(t, '.claude/flowbench/bin/fb.sh')).mode & 0o111).not.toBe(0);
    expect(statSync(join(t, '.claude/flowbench/scripts/run-tests.sh')).mode & 0o111).not.toBe(0);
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
    expect(lock.harness.kitVersion).toBe('0.1.0');
    expect(existsSync(join(t, '.claude/flowbench.base/flowbench/bin/fb.sh'))).toBe(false);
    expect(existsSync(join(t, '.claude/flowbench.base/.claude/flowbench/bin/fb.sh'))).toBe(true);

    const pf = fb(t, 'preflight');
    expect(pf.last, pf.out).toBe('PREFLIGHT OK');
    expect(pf.code).toBe(0);
    expect(fb(t, 'config', 'test_command').lines).toEqual(['make test']);

    git(t, 'add', '-A');
    git(t, 'commit', '-q', '-m', 'dress');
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
    // 1 not executable + 10 permissions (9 allow, 1 deny) + 1 param
    expect(pf.last, pf.out).toBe('PREFLIGHT FAILED 12');
    expect(pf.code).toBe(1);
    expect(pf.lines).toContain('FAIL  script .claude/flowbench/scripts/run-tests.sh is not executable. Run: chmod +x .claude/flowbench/scripts/run-tests.sh');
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
    expect(readFileSync(join(t, '.claude/settings.json'), 'utf8')).toBe(USER_SETTINGS);
    expect(readFileSync(join(t, 'CLAUDE.md'), 'utf8')).toBe(USER_CLAUDE_MD);
  });

  it('a usage error exits 2', () => {
    const t = target();
    expect(install(h, t, '--bogus').code).toBe(2);
    expect(install(h, t, 'a', 'b').code).toBe(2);
  });
});
