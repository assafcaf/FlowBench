/** The workspace worker on real git repos: every answer, and every failure named (R6). */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Workspace, commitAll, git, hashOf, itemsIn } from '../src/index.js';
import { repo, sh, tmp } from './support.js';

describe('items of a list (W6)', () => {
  it('reads a JSON array, keeping non-strings as JSON', () => {
    expect(itemsIn('["a", {"b": 1}]')).toEqual(['a', '{"b":1}']);
  });
  it('reads a "[" that is not JSON as lines', () => {
    expect(itemsIn('[draft]\n- one\n')).toEqual(['- one']);
  });
  it('reads markdown list lines, bulleted or numbered', () => {
    expect(itemsIn('# Tasks\n- a\n* b\n+ c\n1. d\n2) e\n-\nplain\n')).toEqual(['- a', '* b', '+ c', '1. d', '2) e']);
  });
  it('reads the lines a pattern matches, even a JSON array', () => {
    expect(itemsIn('TODO x\nDONE y\nTODO z\n', '^TODO')).toEqual(['TODO x', 'TODO z']);
    expect(itemsIn('["a"]', '^\\[')).toEqual(['["a"]']);
  });
  it('refuses a pattern that is not a regular expression', () => {
    expect(() => itemsIn('x', '(')).toThrow(/The item pattern \( is not a valid regular expression/);
  });
});

describe('content hashes (E4)', () => {
  it('a missing file, an empty file and a folder are not written work', () => {
    const d = tmp();
    writeFileSync(join(d, 'empty'), '');
    writeFileSync(join(d, 'full'), 'x');
    expect(hashOf(join(d, 'none'))).toBeNull();
    expect(hashOf(join(d, 'none', 'deeper'))).toBeNull();
    expect(hashOf(join(d, 'empty'))).toBeNull();
    expect(hashOf(d)).toBeNull();
    expect(hashOf(join(d, 'full'))).toBe('2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881');
  });
  it('a path through a file is absent (ENOTDIR), as a missing folder is', () => {
    const d = tmp();
    writeFileSync(join(d, 'f'), 'x');
    expect(hashOf(join(d, 'f', 'g'))).toBeNull();
  });
});

describe('git', () => {
  it('a git that cannot run in a folder that is not there is an error', () => {
    expect(() => git(join(tmp(), 'gone'), ['status'])).toThrow(/git status could not run/);
  });
  it('commits everything, and says the branch; nothing staged commits nothing', () => {
    const { dir } = repo();
    writeFileSync(join(dir, 'a.md'), 'a\n');
    expect(commitAll(dir, 'add a')).toBe('run-1');
    const head = sh(dir, 'rev-parse', 'HEAD');
    expect(commitAll(dir, 'again')).toBe('run-1');
    expect(sh(dir, 'rev-parse', 'HEAD')).toBe(head);
  });
  it('on a detached HEAD there is no branch to say', () => {
    const { dir } = repo();
    sh(dir, 'checkout', '-q', '--detach');
    expect(commitAll(dir, 'x')).toBeNull();
  });
  it('a folder that is not a repo is an error naming the folder', () => {
    const d = tmp();
    expect(() => commitAll(d, 'x')).toThrow(new RegExp(`Could not stage the work in ${d}`));
  });
});

describe('the workspace', () => {
  it('refuses a place whose folders are not there', () => {
    const p = repo();
    expect(() => new Workspace({ ...p, checkout: join(p.dir, 'nope') })).toThrow(/The run's run checkout .* is not there/);
    expect(() => new Workspace({ ...p, folder: join(p.dir, 'nope') })).toThrow(/The run's main checkout .* is not there/);
  });

  it('keeps run files in the main checkout and everything inside the run', () => {
    const p = repo();
    const ws = new Workspace(p);
    expect(ws.where('.work/runs/r1/x.md', join(p.dir, '.flowbench'))).toBe(join(p.dir, '.work', 'runs', 'r1', 'x.md'));
    expect(ws.where('a.md')).toBe(join(p.dir, 'a.md'));
    expect(() => ws.where('../out.md')).toThrow(/outside the run's folders/);
    expect(() => ws.where('a.md', join(p.dir, 'gone'))).toThrow(/is not there/);
    expect(ws.atRunFiles('see .work/runs/r1/plan.md')).toBe(`see ${join(p.dir, '.work', 'runs', 'r1').replace(/\\/g, '/')}/plan.md`);
    expect(ws.runRel).toBe('.work/runs/r1/');
  });

  it('reads a missing file as absent and any other failure as an error', () => {
    const p = repo();
    const ws = new Workspace(p);
    expect(ws.read('none.md')).toBeUndefined();
    mkdirSync(join(p.dir, 'adir'));
    expect(() => ws.read('adir')).toThrow(/EISDIR/);
  });

  it('copies and writes start files; a source that is not there fails (W5)', async () => {
    const p = repo();
    const ws = new Workspace(p);
    await ws.perform({ kind: 'files', inst: 'main:n', copy: [{ from: 'shared.md', to: '.work/runs/r1/in.md' }], write: [{ to: '.work/runs/r1/b.md', text: 'brief' }] });
    expect(readFileSync(join(p.dir, '.work', 'runs', 'r1', 'in.md'), 'utf8')).toBe('base\n');
    expect(ws.read('.work/runs/r1/b.md')).toBe('brief');
    await expect(ws.perform({ kind: 'files', inst: 'main:n', copy: [{ from: 'gone.md', to: 'x.md' }], write: [] })).rejects.toThrow('gone.md is not there to copy to x.md.');
  });

  it('lists items, or null when the list is not there', async () => {
    const p = repo();
    const ws = new Workspace(p);
    expect(await ws.perform({ kind: 'list', inst: 'main:w', list: '.work/runs/r1/l.md' })).toEqual({ kind: 'list', lines: null });
    ws.write('.work/runs/r1/l.md', 'A1\nB2\nA3\n');
    expect(await ws.perform({ kind: 'list', inst: 'main:w', list: '.work/runs/r1/l.md', match: '^A' })).toEqual({ kind: 'list', lines: ['A1', 'A3'] });
  });

  it('snapshots outputs where the instance works', async () => {
    const p = repo();
    const ws = new Workspace(p);
    expect(await ws.perform({ kind: 'snapshot', inst: 'main:a', paths: ['shared.md', 'none.md'] })).toEqual({ kind: 'snapshot', hashes: { 'shared.md': hashOf(join(p.dir, 'shared.md')), 'none.md': null } });
  });

  it('makes worktrees on their own branches, numbered past the folders already there, and saves their work', async () => {
    const p = repo();
    const ws = new Workspace(p);
    const a = await ws.perform({ kind: 'worktree', inst: 'main:w#1' });
    const b = await ws.perform({ kind: 'worktree', inst: 'main:w#1' });
    if (a.kind !== 'worktree' || b.kind !== 'worktree') throw new Error('expected worktrees');
    expect(a.branch).toBe('flowbench/r1-main-w-1-1');
    expect(b.branch).toBe('flowbench/r1-main-w-1-2');
    writeFileSync(join(a.dir, 'n.md'), 'n\n');
    expect(await ws.perform({ kind: 'save', inst: 'main:w#1', message: 'work', cwd: a.dir })).toEqual({ kind: 'save', branch: a.branch });
    expect(await ws.perform({ kind: 'integrate', inst: 'main:w', branches: [a.branch] })).toEqual({ kind: 'integrate', ok: true });
    expect(readFileSync(join(p.dir, 'n.md'), 'utf8')).toBe('n\n');
  });

  it('a worktree that git refuses is an error naming the instance', async () => {
    const p = repo();
    const ws = new Workspace(p);
    sh(p.dir, 'branch', 'flowbench/r1-x-1');
    await expect(ws.perform({ kind: 'worktree', inst: 'x' })).rejects.toThrow(/Could not make a worktree for x/);
  });

  it('refuses to integrate a branch that is not there, or onto a detached run checkout', async () => {
    const p = repo();
    const ws = new Workspace(p);
    await expect(ws.perform({ kind: 'integrate', inst: 'main:w', branches: ['nope'] })).rejects.toThrow('There is no branch "nope" to integrate.');
    sh(p.dir, 'checkout', '-q', '--detach');
    await expect(ws.perform({ kind: 'integrate', inst: 'main:w', branches: ['main'] })).rejects.toThrow(/is not on a branch/);
  });

  it('commits the run checkout', async () => {
    const p = repo();
    const ws = new Workspace(p);
    writeFileSync(join(p.dir, 'c.md'), 'c\n');
    expect(await ws.perform({ kind: 'commit', message: 'before' })).toEqual({ kind: 'commit' });
    expect(sh(p.dir, 'log', '-1', '--format=%s').trim()).toBe('before');
  });

  it('gathers what each copy wrote, as sections or a JSON array, in copy order', async () => {
    const p = repo();
    const ws = new Workspace(p);
    ws.write('.work/runs/r1/c1.md', 'one\n\n');
    ws.write('.work/runs/r1/c2.md', 'two');
    expect(await ws.perform({ kind: 'gather', inst: 'main:g', out: 'all.md', tpl: 'c{n}.md', copies: [{ n: 1, line: '- first' }, { n: 2 }] })).toEqual({ kind: 'gather', ok: true });
    expect(ws.read('.work/runs/r1/all.md')).toBe('## first\n\none\n\n## Item 2\n\ntwo\n');
    ws.write('.work/runs/r1/j1.json', ' {"a":1} ');
    ws.write('.work/runs/r1/j2.json', '{"a":2}');
    await ws.perform({ kind: 'gather', inst: 'main:g', out: '.work/runs/r1/all.json', tpl: './j{n}.json', copies: [{ n: 1, line: '1. x' }, { n: 2 }] });
    expect(JSON.parse(ws.read('.work/runs/r1/all.json') ?? '')).toEqual([{ a: 1 }, { a: 2 }]);
  });

  it('gathers nothing when a copy wrote nothing, naming it (W7), or when the template has no {n}', async () => {
    const p = repo();
    const ws = new Workspace(p);
    const copies = [1, 2, 3, 4, 5].map((n) => ({ n }));
    expect(await ws.perform({ kind: 'gather', inst: 'main:g', out: 'o.md', tpl: 'c{n}.md', copies })).toEqual({
      kind: 'gather',
      ok: false,
      error: 'Nothing to merge from .work/runs/r1/c1.md, .work/runs/r1/c2.md, .work/runs/r1/c3.md and 2 more: the copy did not write it.',
    });
    expect(await ws.perform({ kind: 'gather', inst: 'main:g', out: 'o.md', tpl: 'c.md', copies })).toEqual({ kind: 'gather', ok: false, error: '"c.md" has no {n} for the copy number.' });
    expect(ws.read('.work/runs/r1/o.md')).toBeUndefined();
  });

  it('says what the repository holds as the run ends: branch, commits since the base, uncommitted files', async () => {
    const p = repo();
    const ws = new Workspace(p);
    writeFileSync(join(p.dir, 'x.md'), 'x\n');
    commitAll(p.dir, 'x');
    writeFileSync(join(p.dir, 'dirty.md'), 'd\n');
    ws.write('.work/runs/r1/ignored.md', 'i');
    expect(await ws.perform({ kind: 'work' })).toEqual({ kind: 'work', branch: 'run-1', dirty: 1, commits: 1 });
    sh(p.dir, 'checkout', '-q', '--detach');
    expect(await ws.perform({ kind: 'work' })).toEqual({ kind: 'work', dirty: 1 });
  });

  it('names a base that is not a commit instead of counting from nowhere', async () => {
    const p = repo();
    const ws = new Workspace({ ...p, base: 'no-such-commit' });
    await expect(ws.perform({ kind: 'work' })).rejects.toThrow(/Could not count the commits since no-such-commit/);
  });

  it('one failed git move does not stop the moves after it', async () => {
    const p = repo();
    const ws = new Workspace(p);
    const bad = ws.perform({ kind: 'integrate', inst: 'main:w', branches: ['nope'] });
    const good = ws.perform({ kind: 'commit', message: 'after' });
    await expect(bad).rejects.toThrow();
    await expect(good).resolves.toEqual({ kind: 'commit' });
  });
});
