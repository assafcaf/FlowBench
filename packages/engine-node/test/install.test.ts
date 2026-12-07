/**
 * Install harness (part 2b): the installable harness is one commit of the person's on a
 * flowbench/install- branch, made in the engine's clone and shown in the person's repository
 * through the mirror. Their working tree, HEAD and every other branch stay as they were.
 */
import { chmodSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { InstallMoved, NoAuthor, cloneIn, commitIn, installHarness, syncClone, type DressEffect } from '../src/index.js';
import { sh, tmp } from './support.js';

function person(identity = true): string {
  const dir = tmp('fb-person-');
  sh(dir, 'init', '-q', '-b', 'main');
  if (identity) {
    sh(dir, 'config', 'user.email', 'me@example.invalid');
    sh(dir, 'config', 'user.name', 'Me');
  }
  writeFileSync(join(dir, 'README.md'), '# app\n');
  writeFileSync(join(dir, '.gitignore'), '.flowbench/\n');
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'bin', 'go.sh'), 'echo go\n');
  chmodSync(join(dir, 'bin', 'go.sh'), 0o755);
  sh(dir, 'add', '-A');
  sh(dir, 'update-index', '--chmod=+x', '--', 'bin/go.sh'); // Windows keeps no mode on disk
  sh(dir, '-c', 'user.name=Me', '-c', 'user.email=me@example.invalid', 'commit', '-qm', 'base');
  writeFileSync(join(dir, 'README.md'), '# app, being edited\n');
  return dir;
}

const state = (dir: string): unknown => ({
  refs: sh(dir, 'for-each-ref', '--format=%(refname) %(objectname)').split('\n').filter((l) => l !== '' && !l.startsWith('refs/heads/flowbench/')),
  head: sh(dir, 'symbolic-ref', 'HEAD'),
  status: sh(dir, 'status', '--porcelain=v1', '--untracked-files=all'),
  readme: readFileSync(join(dir, 'README.md'), 'utf8'),
});

const HARNESS: DressEffect[] = [
  { op: 'write', path: '.claude/agents/planner.md', content: '# planner\n', mode: 'plain' },
  { op: 'write', path: '.mcp.json', content: '{"mcpServers":{}}\n', mode: 'plain' },
  { op: 'write', path: 'bin/go.sh', content: 'echo go, installed\n', mode: 'keep' },
  { op: 'write', path: 'bin/fb.sh', content: 'echo fb\n', mode: 'exec' },
  { op: 'write', path: '.flowbench/lock.json', content: '{"installed":{}}\n', mode: 'plain' },
];
const BRANCH = 'flowbench/install-p-1-mini-v3';

async function setUp(identity = true) {
  const src = person(identity);
  const clone = await syncClone(src, cloneIn(tmp('fb-data-'), 'app'));
  const main = sh(src, 'rev-parse', 'main').trim();
  return { src, clone, main };
}

describe('installHarness (part 2b)', () => {
  it('commits an exec file as executable where the file system keeps no mode (Windows)', async () => {
    const { src, clone, main } = await setUp();
    sh(clone, 'config', 'core.filemode', 'false');
    await installHarness(clone, src, { branch: BRANCH, at: main, effects: HARNESS, message: 'Install mini v3' });
    expect(sh(src, 'ls-tree', BRANCH, 'bin/fb.sh').split(' ')[0]).toBe('100755');
    expect(sh(src, 'ls-tree', BRANCH, '.mcp.json').split(' ')[0]).toBe('100644');
  });

  it('commits the harness on its own branch, authored by the person, committed by FlowBench, and leaves the person\'s repository as it was but for that branch', async () => {
    const { src, clone, main } = await setUp();
    const before = state(src);
    const r = await installHarness(clone, src, { branch: BRANCH, at: main, effects: HARNESS, message: 'Install mini v3' });
    expect(r.made).toBe(true);
    expect(state(src)).toEqual(before);
    expect(sh(src, 'rev-parse', BRANCH).trim()).toBe(r.commit);
    expect(sh(src, 'log', '-1', '--format=%an <%ae>|%cn <%ce>|%s|%P', BRANCH).trim()).toBe(`Me <me@example.invalid>|FlowBench <noreply@flowbench.invalid>|Install mini v3|${main}`);
    // every file the harness writes, ignored or not, is in the commit; the mode kept
    expect(sh(src, 'ls-tree', '-r', '--name-only', BRANCH).split('\n').filter(Boolean).sort()).toEqual(['.claude/agents/planner.md', '.flowbench/lock.json', '.gitignore', '.mcp.json', 'README.md', 'bin/fb.sh', 'bin/go.sh']);
    expect(sh(src, 'ls-tree', BRANCH, 'bin/go.sh').split(' ')[0]).toBe('100755');
    expect(sh(src, 'ls-tree', BRANCH, 'bin/fb.sh').split(' ')[0]).toBe('100755');
    expect(sh(src, 'show', `${BRANCH}:bin/go.sh`)).toBe('echo go, installed\n');
    // no worktree is left behind in the clone
    expect(sh(clone, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length).toBe(1);
  });

  it('the same harness again on the branch changes nothing', async () => {
    const { src, clone, main } = await setUp();
    const first = await installHarness(clone, src, { branch: BRANCH, at: main, effects: HARNESS, message: 'Install' });
    const again = await installHarness(clone, src, { branch: BRANCH, at: first.commit, effects: HARNESS, message: 'Install' });
    expect(again).toEqual({ commit: first.commit, made: false });
    expect(sh(src, 'rev-parse', BRANCH).trim()).toBe(first.commit);
  });

  it('refuses a branch that moved since the plan read it', async () => {
    const { src, clone, main } = await setUp();
    const first = await installHarness(clone, src, { branch: BRANCH, at: main, effects: HARNESS, message: 'Install' });
    await expect(installHarness(clone, src, { branch: BRANCH, at: main, effects: HARNESS, message: 'Install' })).rejects.toBeInstanceOf(InstallMoved);
    expect(await commitIn(clone, BRANCH)).toBe(first.commit);
  });

  it('takes the author given; with none given and none in the repository, it asks', async () => {
    const { src, clone, main } = await setUp(false);
    await expect(installHarness(clone, src, { branch: BRANCH, at: main, effects: HARNESS, message: 'Install' })).rejects.toBeInstanceOf(NoAuthor);
    const r = await installHarness(clone, src, { branch: BRANCH, at: main, effects: HARNESS, message: 'Install', author: { name: 'Dana', email: 'dana@example.invalid' } });
    expect(sh(src, 'log', '-1', '--format=%an <%ae>|%cn', r.commit).trim()).toBe('Dana <dana@example.invalid>|FlowBench');
  });

  it('only installs on a flowbench/install- branch', async () => {
    const { src, clone, main } = await setUp();
    await expect(installHarness(clone, src, { branch: 'main', at: main, effects: HARNESS, message: 'Install' })).rejects.toThrow(/flowbench\/install- branch/);
    expect(sh(src, 'rev-parse', 'main').trim()).toBe(main);
  });
});
