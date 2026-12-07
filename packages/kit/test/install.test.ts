/** install.sh / uninstall.sh / bin/dress.mjs on a compiled pad-like harness and a temp git repo. */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { compile } from '@flowbench/core';
import { KIT } from '../src/index.js';
import { FB, IS_WINDOWS, REPO_ROOT, cleanTemps, fb, git, gitRepo, harnessDir, run, writeFile } from './helpers.js';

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
    expect(r.lines).toContain('CREATE .flowbench/bin/fb.sh');
    expect(r.lines).toContain('CREATE .claude/agents/planner.md');
    expect(r.lines).toContain('UPDATE .claude/settings.json');
    expect(r.lines).not.toContain('UPDATE CLAUDE.md');
    expect(r.lines).toContain('CREATE .flowbench/config.env');
    expect(r.out).toMatch(/\+\d+ new · ~\d+ changed · -0 removed/);
    expect(r.last).toMatch(/^Dry run: nothing was written/);
    expect(status(t)).toBe('');
    expect(existsSync(join(t, '.flowbench/lock.json'))).toBe(false);
  });

  it('--json prints the DressPlan', () => {
    const t = target();
    const r = install(h, t, '--json');
    const plan = JSON.parse(r.out) as { harness: { name: string }; steps: unknown[]; lock: { format: string } };
    expect(plan.harness.name).toBe('ship');
    expect(plan.lock.format).toBe('flowbench.lock/v2');
    expect(status(t)).toBe('');
  });

  it('--apply dresses: files, merged settings, lock, CLAUDE.md untouched; preflight passes; re-dress is a no-op', () => {
    const t = target();
    const r = install(h, t, '--apply', '--set', 'test_command=make test');
    expect(r.code, r.out + r.err).toBe(0);
    expect(r.last).toMatch(/^Dressed .* with ship 0\.1\.0\./);
    // Commit first, then preflight: an uncommitted harness fails preflight (below).
    expect(r.last).toMatch(/ Next: commit the new files .*, then check it with `bash \.flowbench\/bin\/fb\.sh preflight`\.$/);
    if (process.platform !== 'win32') {
      expect(statSync(join(t, '.flowbench/bin/fb.sh')).mode & 0o111).not.toBe(0);
      expect(statSync(join(t, '.flowbench/scripts/run-tests.sh')).mode & 0o111).not.toBe(0);
    }
    const settings = JSON.parse(readFileSync(join(t, '.claude/settings.json'), 'utf8')) as { model: string; permissions: { allow: string[]; deny: string[] } };
    expect(settings.model).toBe('sonnet');
    expect(settings.permissions.allow[0]).toBe('Bash(ls *)');
    expect(settings.permissions.allow.join(' ')).not.toContain('fb.sh');
    expect(settings.permissions.deny).toContain('Bash(git push *)');
    const md = readFileSync(join(t, 'CLAUDE.md'), 'utf8');
    expect(md).toBe(USER_CLAUDE_MD);
    expect(readFileSync(join(t, '.gitignore'), 'utf8')).toBe('node_modules/\n.work/\n.claude/worktrees/\n*.flowbench-new\n');
    expect(readFileSync(join(t, '.flowbench/config.env'), 'utf8')).toContain('test_command=make test\n');
    const lock = JSON.parse(readFileSync(join(t, '.flowbench/lock.json'), 'utf8')) as { harness: { name: string; kitVersion: string } };
    expect(lock.harness.name).toBe('ship');
    expect(lock.harness.kitVersion).toBe(KIT.version);
    // base copies: under .flowbench/base/ with a .base suffix, so no .md skill/agent copy
    expect(existsSync(join(t, '.claude/flowbench.base'))).toBe(false);
    expect(existsSync(join(t, '.flowbench/base/.flowbench/bin/fb.sh.base'))).toBe(true);
    expect(existsSync(join(t, '.flowbench/base/.claude/settings.json.base'))).toBe(true);
    const baseFiles = walk(join(t, '.flowbench/base'));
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
    // the agents' hooks run through the compiled runner, which needs node: preflight says it found it
    expect(pf.lines.some((l) => /^ok {4}hooks: node /.test(l)), pf.out).toBe(true);
    expect(fb(t, 'config', 'test_command').lines).toEqual(['make test']);
    const again = install(h, t, '--apply');
    expect(again.code).toBe(0);
    expect(again.last).toMatch(/^Nothing to do: .* already dressed with ship 0\.1\.0/);
    expect(status(t)).toBe('');
  });

  it('preflight counts what is broken', () => {
    const t = target();
    install(h, t, '--apply');
    writeFile(t, '.flowbench/scripts/run-tests.sh', readFileSync(join(t, '.flowbench/scripts/run-tests.sh'), 'utf8'), false);
    writeFile(t, '.claude/settings.json', USER_SETTINGS);
    writeFile(t, '.flowbench/config.env', 'other=1\n');
    writeFile(t, '.claude/agents/planner.md', 'edited\n');
    const pf = fb(t, 'preflight');
    // 1 not executable + every permission + 1 param + the uncommitted harness
    const fails = pf.lines.filter((l) => l.startsWith('FAIL'));
    expect(pf.last, pf.out).toBe(`PREFLIGHT FAILED ${fails.length}`);
    expect(fails.filter((l) => l.startsWith('FAIL  permission:')).length).toBeGreaterThan(0);
    expect(fails.filter((l) => l.startsWith('FAIL  config:')).length).toBe(1);
    expect(fails.filter((l) => l.startsWith('FAIL  harness:')).length).toBe(1);
    expect(pf.code).toBe(1);
    if (process.platform !== 'win32') expect(pf.lines).toContain('FAIL  script .flowbench/scripts/run-tests.sh is not executable. Run: chmod +x .flowbench/scripts/run-tests.sh');
    expect(pf.lines).toContain('WARN  file .claude/agents/planner.md differs from the harness version (edited here)');
  });

  it('refuses a dirty target and a non-repo', () => {
    const t = target();
    writeFile(t, '.claude/settings.json', USER_SETTINGS.replace('}', ', "x": 1 }'));
    const r = install(h, t, '--apply');
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/BLOCKED \.claude\/settings\.json has uncommitted changes/);
    expect(r.out).toContain('Nothing was written.');
    expect(existsSync(join(t, '.flowbench'))).toBe(false);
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
    expect(dry.lines).toContain('DELETE .flowbench/bin/fb.sh');
    expect(dry.last).toMatch(/^Dry run/);
    const r = uninstall(h, t, '--apply');
    expect(r.code, r.out + r.err).toBe(0);
    expect(r.last).toMatch(/^Undressed /);
    expect(git(t, 'diff', '--stat', before).out).toBe('');
    expect(status(t).split('\n').filter((l) => l.startsWith('??'))).toEqual([]); // nothing left behind
    expect(existsSync(join(t, '.flowbench'))).toBe(false);
    expect(existsSync(join(t, '.flowbench/lock.json'))).toBe(false);
    expect(existsSync(join(t, '.claude/flowbench.base'))).toBe(false);
    expect(existsSync(join(t, '.flowbench/base'))).toBe(false);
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
    const nb = join(t, '.flowbench/base');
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
    expect(existsSync(join(t, '.flowbench/base/.claude/settings.json.base'))).toBe(true);
    expect(existsSync(join(t, '.flowbench/base/.flowbench/bin/fb.sh.base'))).toBe(true);
    git(t, 'add', '-A');
    git(t, 'commit', '-q', '-m', 'moved');
    expect(install(h, t, '--apply').last).toMatch(/^Nothing to do/);
    expect(uninstall(h, t, '--apply').code).toBe(0);
    expect(git(t, 'diff', '--stat', before).out).toBe('');
    expect(readFileSync(join(t, '.claude/settings.json'), 'utf8')).toBe(USER_SETTINGS);
    expect(existsSync(join(t, '.flowbench'))).toBe(false);
  });
});

describe('preflight per target', () => {
  // Codex runs no hooks in an engine run (T10), so this codex + pi harness has agents without hooks
  const src = JSON.parse(readFileSync(join(REPO_ROOT, 'fixtures/pad-like/workflow.targets.json'), 'utf8')) as { library: { agents: Array<{ hooks?: unknown }> } };
  for (const a of src.library.agents) delete a.hooks;
  const r = compile(src, { kit: KIT, compilerVersion: '0.1.0', targets: ['codex', 'pi'] });
  const h = harnessDir(r.tree!);

  it('checks each exec target\'s permission file, warns about its CLI and trust, and skips settings.json without Claude', () => {
    const t = gitRepo({ 'README.md': '# t\n' });
    const d = install(h, t, '--apply', '--set', 'test_command=npm test');
    expect(d.code, d.out + d.err).toBe(0);
    git(t, 'add', '-A');
    git(t, 'commit', '-q', '-m', 'dressed');
    const p = fb(t, 'preflight');
    expect(p.last, p.out).toBe('PREFLIGHT OK');
    expect(p.lines).toContain('ok    targets: codex pi');
    expect(p.out).not.toMatch(/launch\.sh/);
    expect(p.lines).toContain('ok    codex: permissions .codex/rules/flowbench.rules');
    expect(p.lines).toContain('ok    pi: permissions .pi/extensions/flowbench-guard.ts');
    expect(p.out).not.toMatch(/settings/);
    expect(p.lines.filter((l) => /^WARN {2}(codex|pi): .* trusted project/.test(l))).toHaveLength(2);
    if (!IS_WINDOWS) {
      const bare = run('bash', [FB, 'preflight'], t, { PATH: '/usr/bin:/bin' });
      expect(bare.out).toMatch(/WARN {2}codex: the codex CLI is not on PATH/);
      expect(bare.last).toBe('PREFLIGHT OK');
    }
    rmSync(join(t, '.pi/extensions/flowbench-guard.ts'));
    const broken = fb(t, 'preflight');
    expect(broken.out).toMatch(/FAIL {2}pi: .pi\/extensions\/flowbench-guard.ts is missing/);
    expect(broken.last).toMatch(/^PREFLIGHT FAILED/);
  });
});
