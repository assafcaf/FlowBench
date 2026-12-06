import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { gitInfo, gitInfoAsync, gitPointer } from '../src/runs/git.js';
import { initRepo } from '../src/runs/repos.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const repo = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'fb-git-'));
  dirs.push(d);
  const g = (...a: string[]) => execFileSync('git', a, { cwd: d, stdio: 'pipe' });
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@t');
  g('config', 'user.name', 't');
  return d;
};
const g = (d: string, ...a: string[]) => execFileSync('git', a, { cwd: d, stdio: 'pipe', encoding: 'utf8' }).trim();

describe('gitInfo', () => {
  it('a folder that is not a repo', async () => {
    const d = mkdtempSync(join(tmpdir(), 'fb-nogit-'));
    dirs.push(d);
    expect(gitInfo(d)).toEqual({ repo: false, dirty: [] });
    expect(await gitInfoAsync(d)).toEqual({ repo: false, dirty: [] });
  });

  it('three states: a repository, a plain folder, a .git pointing outside it git cannot follow (never made a repository)', async () => {
    // a worktree mounted into a container: its .git names a host path the container doesn't have
    const d = mkdtempSync(join(tmpdir(), 'fb-wt-'));
    dirs.push(d);
    writeFileSync(join(d, '.git'), 'gitdir: C:/src/app/.git/worktrees/feature\n');
    const want = { repo: false, dirty: [], outside: 'C:/src/app/.git/worktrees/feature' };
    expect(gitInfo(d)).toEqual(want);
    expect(await gitInfoAsync(d)).toEqual(want);
    expect(() => initRepo(d, {})).toThrow(/Can't run here: its .git points to C:\/src\/app/);
    expect(readFileSync(join(d, '.git'), 'utf8')).toMatch(/^gitdir:/); // untouched
    // a submodule's relative pointer up and out
    writeFileSync(join(d, '.git'), 'gitdir: ../.git/modules/lib\n');
    expect(gitInfo(d).outside).toBe('../.git/modules/lib');
    // a pointer into the folder itself, and a .git folder, are not "outside"
    writeFileSync(join(d, '.git'), 'gitdir: ./.real-git\n');
    expect(gitPointer(d)).toBeUndefined();
    // a worktree git can follow (same disk) stays a repository
    const main = repo();
    writeFileSync(join(main, 'a'), 'x');
    g(main, 'add', '-A');
    g(main, 'commit', '-qm', 'one');
    const wt = join(mkdtempSync(join(tmpdir(), 'fb-wt2-')), 'feature');
    dirs.push(wt);
    g(main, 'worktree', 'add', '-q', '-b', 'feature', wt);
    expect(gitInfo(wt)).toMatchObject({ repo: true, branch: 'feature' });
  });

  it('before the first commit: the branch, no head, untracked files', async () => {
    const d = repo();
    writeFileSync(join(d, 'a b.txt'), 'x');
    const want = { repo: true, branch: 'main', dirty: ['a b.txt'] };
    expect(gitInfo(d)).toEqual(want);
    expect(await gitInfoAsync(d)).toEqual(want);
  });

  it('head, a rename, a change, a new file; a subfolder sees only its own paths', async () => {
    const d = repo();
    mkdirSync(join(d, 'sub'));
    writeFileSync(join(d, 'sub', 'old.md'), 'one\ntwo\nthree\n');
    writeFileSync(join(d, 'top.md'), 'x');
    g(d, 'add', '-A');
    g(d, 'commit', '-qm', 'one');
    const head = g(d, 'rev-parse', 'HEAD');
    renameSync(join(d, 'sub', 'old.md'), join(d, 'sub', 'new.md'));
    g(d, 'add', '-A');
    writeFileSync(join(d, 'top.md'), 'y');
    writeFileSync(join(d, 'sub', 'fresh.md'), 'z');
    const want = { repo: true, branch: 'main', head, dirty: ['sub/fresh.md', 'sub/new.md', 'top.md'] };
    expect(gitInfo(d)).toEqual(want);
    expect(await gitInfoAsync(d)).toEqual(want);
    expect(gitInfo(join(d, 'sub'))).toEqual({ ...want, dirty: ['fresh.md', 'new.md'] });
  });

  it('a detached head has no branch', async () => {
    const d = repo();
    writeFileSync(join(d, 'a'), 'x');
    g(d, 'add', '-A');
    g(d, 'commit', '-qm', 'one');
    g(d, 'checkout', '-q', '--detach');
    const info = await gitInfoAsync(d);
    expect(info.branch).toBeUndefined();
    expect(info.head).toMatch(/^[0-9a-f]{40}$/);
  });

  it('reads only: an index whose stat data another OS wrote is not rewritten, and an unchanged file is clean', async () => {
    const d = repo();
    writeFileSync(join(d, 'a.md'), 'same\n');
    g(d, 'add', '-A');
    g(d, 'commit', '-qm', 'one');
    // the same bytes and mtime under a new inode and ctime: what a bind mount of a Windows clone shows
    const st = statSync(join(d, 'a.md'));
    copyFileSync(join(d, 'a.md'), join(d, 'a.tmp'));
    renameSync(join(d, 'a.tmp'), join(d, 'a.md'));
    utimesSync(join(d, 'a.md'), st.atime, st.mtime);
    const index = readFileSync(join(d, '.git', 'index'));
    expect(gitInfo(d).dirty).toEqual([]);
    expect((await gitInfoAsync(d, 'normal')).dirty).toEqual([]);
    expect(readFileSync(join(d, '.git', 'index')).equals(index)).toBe(true);
  });

  it("'normal' names an untracked folder once; 'all' names each file in it", async () => {
    const d = repo();
    writeFileSync(join(d, 'a'), 'x');
    g(d, 'add', '-A');
    g(d, 'commit', '-qm', 'one');
    mkdirSync(join(d, 'new', 'deep'), { recursive: true });
    for (const f of ['1', '2', 'deep/3']) writeFileSync(join(d, 'new', f), f);
    expect((await gitInfoAsync(d, 'normal')).dirty).toEqual(['new/']);
    expect((await gitInfoAsync(d)).dirty).toEqual(['new/1', 'new/2', 'new/deep/3']);
  });
});
