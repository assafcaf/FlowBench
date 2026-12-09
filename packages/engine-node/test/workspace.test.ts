/** The workspace worker on real git repos: every answer, and every failure named (R6). */
import { DRESS_LIMITS, RUN_LAYOUT } from '@flowbench/contracts';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Workspace, changedPaths, commitAll, git, hashOf, itemsIn, filesInCheckout, makeRunPlace, removeRunPlace, runFolder, runPlaceIn, type Git } from '../src/index.js';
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
    // reading stops one past the most a step runs, so the engine can say the list is too long (B3)
    expect(itemsIn('- a\n- b\n- c\n- d\n', undefined, 2)).toEqual(['- a', '- b', '- c']);
    expect(itemsIn('["a", "b", "c", "d"]', undefined, 1)).toEqual(['a', 'b']);
    expect(() => itemsIn('x', '(')).toThrow(/The item pattern \( is not a valid regular expression/);
  });
});

describe('content hashes (E4)', () => {
  it('a missing file and a folder are not written work; an empty file is (ADR-0051, runs (m))', () => {
    const d = tmp();
    writeFileSync(join(d, 'empty'), '');
    writeFileSync(join(d, 'full'), 'x');
    expect(hashOf(join(d, 'none'))).toBeNull();
    expect(hashOf(join(d, 'none', 'deeper'))).toBeNull();
    expect(hashOf(join(d, 'empty'))).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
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
  it('commits everything, and says the branch; nothing staged commits nothing', async () => {
    const { dir } = repo();
    writeFileSync(join(dir, 'a.md'), 'a\n');
    expect(await commitAll(dir, 'add a')).toBe('run-1');
    const head = sh(dir, 'rev-parse', 'HEAD');
    expect(await commitAll(dir, 'again')).toBe('run-1');
    expect(sh(dir, 'rev-parse', 'HEAD')).toBe(head);
  });
  it('on a detached HEAD there is no branch to say', async () => {
    const { dir } = repo();
    sh(dir, 'checkout', '-q', '--detach');
    expect(await commitAll(dir, 'x')).toBeNull();
  });
  it('a folder that is not a repo is an error naming the folder', async () => {
    const d = tmp();
    await expect(commitAll(d, 'x')).rejects.toThrow(`Could not stage the work in ${d}`);
  });
});

describe('the workspace', () => {
  it('refuses a place whose folders are not there', () => {
    const p = repo();
    expect(() => new Workspace({ ...p, checkout: join(p.dir, 'nope') })).toThrow(/The run checkout .* is not there/);
  });

  it('keeps run files in the run\'s own folder and everything inside the run (W1, W16)', () => {
    const p = repo();
    const ws = new Workspace(p);
    expect(ws.where('.work/runs/r1/x.md', join(p.dir, '.flowbench'))).toBe(join(p.dir, '.work', 'runs', 'r1', 'x.md'));
    expect(ws.where('a.md')).toBe(join(p.dir, 'a.md'));
    expect(() => ws.where('../out.md')).toThrow(/outside the run's folders/);
    expect(() => ws.where('a.md', join(p.dir, 'gone'))).toThrow(/is not there/);
    expect(() => ws.where('.work/runs/r2/x.md')).toThrow(/names another run's files/);
    expect(ws.where('./.work/runs/r1/y.md')).toBe(join(p.files, 'y.md'));
    // ADR-0049: the run's files are in its checkout, where the plan names them: an agent is shown no second folder
    const own = runPlaceIn(join(p.dir, 'data', 'r1'), 'r1', p.base, RUN_LAYOUT);
    expect(own).toEqual({ runId: 'r1', files: join(p.dir, 'data', 'r1', 'checkout', '.work', 'runs', 'r1'), checkout: join(p.dir, 'data', 'r1', 'checkout'), worktrees: join(p.dir, 'data', 'r1', 'wt'), base: p.base });
    expect(filesInCheckout(own)).toBe(true);
    // layout 3: the run's folder names neither runs/ nor the run, so no path an agent sees shares a segment with a plan path
    const opaque = runFolder(join(p.dir, 'data'), 'r1', RUN_LAYOUT);
    expect(opaque).toMatch(/[/\\]places[/\\][0-9a-f]{12}$/);
    // only the part the engine names is checked: the temporary folder above it is random and may hold 'r1'
    expect(opaque.slice(join(p.dir, 'data').length)).not.toMatch(/r1|[/\\]runs[/\\]/);
    expect(runFolder(join(p.dir, 'data'), 'r1', RUN_LAYOUT)).toBe(opaque);
    expect(runFolder(join(p.dir, 'data'), 'r1', 2)).toBe(join(p.dir, 'data', 'runs', 'r1'));
    expect(runFolder(join(p.dir, 'data'), 'r1', undefined)).toBe(join(p.dir, 'data', 'runs', 'r1'));
    // a run whose RunStarted names no layout started before: its files/ folder beside the checkout
    const before = runPlaceIn(join(p.dir, 'data', 'r0'), 'r0', p.base, undefined);
    expect(before.files).toBe(join(p.dir, 'data', 'r0', 'files'));
    expect(filesInCheckout(before)).toBe(false);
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
    // ADR-0059 amendment 1: what it wrote, hashed, so a run that carries this step can prove it
    expect(await ws.perform({ kind: 'files', inst: 'main:n', copy: [{ from: 'shared.md', to: '.work/runs/r1/in.md' }], write: [{ to: '.work/runs/r1/b.md', text: 'brief' }] })).toEqual({
      kind: 'files',
      hashes: { '.work/runs/r1/in.md': createHash('sha256').update('base\n').digest('hex'), '.work/runs/r1/b.md': createHash('sha256').update('brief').digest('hex') },
    });
    expect(readFileSync(join(p.dir, '.work', 'runs', 'r1', 'in.md'), 'utf8')).toBe('base\n');
    expect(ws.read('.work/runs/r1/b.md')).toBe('brief');
    await expect(ws.perform({ kind: 'files', inst: 'main:n', copy: [{ from: 'gone.md', to: 'x.md' }], write: [] })).rejects.toThrow('gone.md is not there to copy to x.md.');
  });

  it('lists items, or null when the list is not there', async () => {
    const p = repo();
    const ws = new Workspace(p);
    expect(await ws.perform({ kind: 'list', inst: 'main:w', list: '.work/runs/r1/l.md', max: 1000 })).toEqual({ kind: 'list', lines: null });
    ws.write('.work/runs/r1/l.md', 'A1\nB2\nA3\n');
    expect(await ws.perform({ kind: 'list', inst: 'main:w', list: '.work/runs/r1/l.md', max: 1000, match: '^A' })).toEqual({ kind: 'list', lines: ['A1', 'A3'] });
  });

  it('snapshots outputs where the instance works', async () => {
    const p = repo();
    const ws = new Workspace(p);
    expect(await ws.perform({ kind: 'snapshot', inst: 'main:a', paths: ['shared.md', 'none.md'] })).toEqual({ kind: 'snapshot', hashes: { 'shared.md': hashOf(join(p.dir, 'shared.md')), 'none.md': null } });
  });

  it('makes a worktree per attempt on its own branch, gives the same one when asked again (a crash, review F4), and saves its work', async () => {
    const p = repo();
    const ws = new Workspace(p);
    const a = await ws.perform({ kind: 'worktree', inst: 'main:w#1', attempt: 1 });
    const again = await ws.perform({ kind: 'worktree', inst: 'main:w#1', attempt: 1 });
    const b = await ws.perform({ kind: 'worktree', inst: 'main:w#1', attempt: 2 });
    if (a.kind !== 'worktree' || b.kind !== 'worktree') throw new Error('expected worktrees');
    expect(a).toEqual({ kind: 'worktree', dir: join(p.dir, '.work', 'wt', 'r1', 'main-w-1-a1'), branch: 'flowbench/r1-main-w-1-a1' });
    expect(again).toEqual(a);
    expect(b.branch).toBe('flowbench/r1-main-w-1-a2');
    expect(sh(p.dir, 'worktree', 'list').trim().split('\n')).toHaveLength(3);
    writeFileSync(join(a.dir, 'n.md'), 'n\n');
    expect(await ws.perform({ kind: 'save', inst: 'main:w#1', message: 'work', cwd: a.dir })).toEqual({ kind: 'save', branch: a.branch });
    expect(await ws.perform({ kind: 'integrate', inst: 'main:w', branches: [a.branch] })).toEqual({ kind: 'integrate', ok: true });
    // integrating again (asked again after a crash) changes nothing
    const head = sh(p.dir, 'rev-parse', 'HEAD');
    expect(await ws.perform({ kind: 'integrate', inst: 'main:w', branches: [a.branch] })).toEqual({ kind: 'integrate', ok: true });
    expect(sh(p.dir, 'rev-parse', 'HEAD')).toBe(head);
    expect(readFileSync(join(p.dir, 'n.md'), 'utf8')).toBe('n\n');
  });

  it('a worktree asked again on another branch is a worktree off its branch, naming both (FLOW-133)', async () => {
    const p = repo();
    const ws = new Workspace(p);
    const a = await ws.perform({ kind: 'worktree', inst: 'x', attempt: 1 });
    if (a.kind !== 'worktree') throw new Error('expected a worktree');
    sh(a.dir, 'checkout', '-qb', 'other');
    await expect(ws.perform({ kind: 'worktree', inst: 'x', attempt: 1 })).rejects.toMatchObject({ offBranch: { expected: 'flowbench/r1-x-a1', on: 'other', commits: 0 }, message: 'A worktree of the run is on other, not on its branch flowbench/r1-x-a1.' });
  });

  it('a worktree that git refuses is an error naming the instance', async () => {
    const p = repo();
    const ws = new Workspace(p);
    sh(p.dir, 'branch', 'flowbench/r1-x-a1');
    await expect(ws.perform({ kind: 'worktree', inst: 'x', attempt: 1 })).rejects.toThrow(/Could not make a worktree for x/);
  });

  it('a merge a crash left half done is undone before integrating (review F4)', async () => {
    const p = repo();
    sh(p.dir, 'checkout', '-qb', 'side');
    writeFileSync(join(p.dir, 'shared.md'), 'side\n');
    sh(p.dir, 'commit', '-qam', 'side');
    sh(p.dir, 'checkout', '-q', 'run-1');
    writeFileSync(join(p.dir, 'shared.md'), 'mine\n');
    sh(p.dir, 'commit', '-qam', 'mine');
    // the crash: a merge stopped on its conflict, never recorded
    spawnSync('git', ['merge', '-q', 'side'], { cwd: p.dir });
    expect(existsSync(join(p.dir, '.git', 'MERGE_HEAD'))).toBe(true);
    const ws = new Workspace(p);
    // asked again, the integrate undoes the leftover, merges again, and answers the conflict itself
    expect(await ws.perform({ kind: 'integrate', inst: 'main:w', branches: ['side'] })).toEqual({ kind: 'integrate', ok: false, branch: 'side', files: ['shared.md'] });
    expect(existsSync(join(p.dir, '.git', 'MERGE_HEAD'))).toBe(false);
  });

  it('refuses to integrate a branch that is not there, or onto a detached run checkout', async () => {
    const p = repo();
    const ws = new Workspace(p);
    await expect(ws.perform({ kind: 'integrate', inst: 'main:w', branches: ['nope'] })).rejects.toThrow('There is no branch "nope" to integrate.');
    sh(p.dir, 'checkout', '-q', '--detach');
    // ADR-0049 amendment 3: a run checkout on no branch is off the run branch, named so
    await expect(ws.perform({ kind: 'integrate', inst: 'main:w', branches: ['main'] })).rejects.toThrow('The run checkout is on no branch, not on the run branch run-1.');
    // a place with no run branch (found only to read its files) still never merges onto no branch
    const { branch: _none, ...unpinned } = p;
    await expect(new Workspace(unpinned).perform({ kind: 'integrate', inst: 'main:w', branches: ['main'] })).rejects.toThrow(/is not on a branch/);
  });

  it('fills settings into the files an agent reads, where the workflow named them, and no commit takes them (ADR-0041)', async () => {
    const p = repo();
    const ws = new Workspace(p);
    mkdirSync(join(p.dir, '.claude', 'agents'), { recursive: true });
    const def = 'Plans are for {param:jira}; tests pass `{param:test}`; {param:secret} stays.\n';
    writeFileSync(join(p.dir, '.claude', 'agents', 'a.md'), def);
    sh(p.dir, 'add', '-A');
    sh(p.dir, 'commit', '-qm', 'harness');
    const files = ['.claude/agents/a.md', '.flowbench/agents/a.md'];
    await ws.fill(p.dir, files, { jira: 'PROJ', test: 'npm test' });
    expect(readFileSync(join(p.dir, '.claude', 'agents', 'a.md'), 'utf8')).toBe('Plans are for PROJ; tests pass `npm test`; {param:secret} stays.\n');
    expect(existsSync(join(p.dir, '.flowbench', 'agents', 'a.md'))).toBe(false);
    // the run's commits and its worktrees keep the harness as dressed
    writeFileSync(join(p.dir, 'c.md'), 'c\n');
    await ws.perform({ kind: 'commit', message: 'work' });
    expect(sh(p.dir, 'show', 'HEAD:.claude/agents/a.md')).toBe(def);
    expect(sh(p.dir, 'status', '--porcelain').trim()).toBe('');
    const w = await ws.perform({ kind: 'worktree', inst: 'main:w', attempt: 1 });
    if (w.kind !== 'worktree') throw new Error('expected a worktree');
    expect(readFileSync(join(w.dir, '.claude', 'agents', 'a.md'), 'utf8')).toBe(def);
    await ws.fill(w.dir, files, { jira: 'PROJ', test: 'npm test' });
    // asked again (the next turn), nothing changes
    await ws.fill(w.dir, files, { jira: 'PROJ', test: 'npm test' });
    expect(readFileSync(join(w.dir, '.claude', 'agents', 'a.md'), 'utf8')).toContain('for PROJ;');
    writeFileSync(join(w.dir, 'n.md'), 'n\n');
    await ws.perform({ kind: 'save', inst: 'main:w', message: 'work', cwd: w.dir });
    expect(await ws.perform({ kind: 'integrate', inst: 'main:w', branches: [w.branch] })).toEqual({ kind: 'integrate', ok: true });
    expect(sh(p.dir, 'show', 'HEAD:.claude/agents/a.md')).toBe(def);
    // a file the run made itself is filled too, and is not git's to keep out
    writeFileSync(join(p.dir, 'own.md'), 'x {param:jira}\n');
    await ws.fill(p.dir, ['own.md'], { jira: 'PROJ' });
    expect(readFileSync(join(p.dir, 'own.md'), 'utf8')).toBe('x PROJ\n');
    await expect(ws.fill(p.dir, ['.work/runs/other/x.md'], {})).rejects.toThrow(/another run's files/);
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
    expect(await ws.perform({ kind: 'gather', inst: 'main:g', out: 'all.md', tpl: 'c{n}.md', copies: [{ n: 1, line: '- first' }, { n: 2 }] })).toEqual({ kind: 'gather', ok: true, hashes: { '.work/runs/r1/all.md': createHash('sha256').update('## first\n\none\n\n## Item 2\n\ntwo\n').digest('hex') } });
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
    await commitAll(p.dir, 'x');
    writeFileSync(join(p.dir, 'dirty.md'), 'd\n');
    ws.write('.work/runs/r1/ignored.md', 'i');
    const author = { name: 't', email: 't@t' };
    expect(await ws.perform({ kind: 'work' })).toEqual({ kind: 'work', branch: 'run-1', dirty: 1, commits: 1, files: ['dirty.md'], author });
    sh(p.dir, 'checkout', '-q', '--detach');
    expect(await ws.perform({ kind: 'work' })).toEqual({ kind: 'work', dirty: 1, files: ['dirty.md'], author });
    // a repository that names no author, or only half of one, gives none
    sh(p.dir, 'config', '--unset', 'user.email');
    expect(await ws.perform({ kind: 'work' })).toEqual({ kind: 'work', dirty: 1, files: ['dirty.md'] });
  });

  it('a person\'s commit: the author they give, else the repository\'s; the committer FlowBench; nothing staged commits nothing', async () => {
    const p = repo();
    const ws = new Workspace(p);
    writeFileSync(join(p.dir, 'left.md'), 'l\n');
    const r = await ws.perform({ kind: 'work', commit: { message: 'Keep it', by: 'dana' } });
    expect(r).toMatchObject({ kind: 'work', dirty: 0, commit: sh(p.dir, 'rev-parse', 'HEAD').trim() });
    expect(sh(p.dir, 'log', '-1', '--format=%an <%ae>|%cn <%ce>|%s').trim()).toBe('t <t@t>|FlowBench <noreply@flowbench.invalid>|Keep it');
    writeFileSync(join(p.dir, 'more.md'), 'm\n');
    await ws.perform({ kind: 'work', commit: { message: 'More', author: { name: 'Dana Q', email: 'dana@example.com' } } });
    expect(sh(p.dir, 'log', '-1', '--format=%an <%ae>|%cn <%ce>').trim()).toBe('Dana Q <dana@example.com>|FlowBench <noreply@flowbench.invalid>');
    // nothing left to stage: no commit, and the reading says so
    expect(await ws.perform({ kind: 'work', commit: { message: 'Empty', author: { name: 'Dana Q', email: 'dana@example.com' } } })).not.toHaveProperty('commit');
    // no author given and none in the repository: refused, never made up
    sh(p.dir, 'config', '--unset', 'user.name');
    writeFileSync(join(p.dir, 'x.md'), 'x\n');
    await expect(ws.perform({ kind: 'work', commit: { message: 'Nobody' } })).rejects.toThrow(/name no author/);
  });

  it('names every kind of uncommitted change once, a rename by its new path, and at most the limit of them', async () => {
    expect(changedPaths(' M a.md\0?? new dir/b c.md\0R  to.md\0from.md\0 D gone.md\0')).toEqual(['a.md', 'new dir/b c.md', 'to.md', 'gone.md']);
    expect(changedPaths('')).toEqual([]);
    const p = repo();
    const ws = new Workspace(p);
    for (let i = 0; i <= DRESS_LIMITS.workFiles; i++) writeFileSync(join(p.dir, `f${String(i)}.md`), 'x\n');
    const r = await ws.perform({ kind: 'work' });
    expect(r).toMatchObject({ kind: 'work', dirty: DRESS_LIMITS.workFiles + 1 });
    expect(r.kind === 'work' ? r.files?.length : 0).toBe(DRESS_LIMITS.workFiles);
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

describe("the run's own folder (ADR-0022)", () => {
  /** A clone on `main` with one commit; the run's folder somewhere else, as the engine's data dir would hold it. */
  function clone(): { clone: string; base: string; dir: string } {
    const p = repo();
    sh(p.dir, 'checkout', '-q', 'main');
    return { clone: p.dir, base: p.base, dir: join(tmp('fb-data-'), 'runs', 'r1') };
  }

  it('makes the checkout as a worktree of the clone on the run branch, from the base, and the files folder beside it', async () => {
    const c = clone();
    const place = await makeRunPlace(c.clone, c.dir, 'r1', { base: c.base, branch: 'flowbench/r1', layout: RUN_LAYOUT });
    expect(place).toEqual(runPlaceIn(c.dir, 'r1', c.base, RUN_LAYOUT, undefined, 'flowbench/r1'));
    expect(sh(place.checkout, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('flowbench/r1');
    expect(sh(place.checkout, 'rev-parse', 'HEAD').trim()).toBe(c.base);
    expect(existsSync(place.files)).toBe(true);
    // the person's own working folder is untouched: still on main, nothing new in it
    expect(sh(c.clone, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('main');
    expect(sh(c.clone, 'status', '--porcelain').trim()).toBe('');
  });

  it("links the run's files into the workflow's own worktrees, takes in what was written there before, and leaves the clone alone", async () => {
    const c = clone();
    const place = await makeRunPlace(c.clone, c.dir, 'r1', { base: c.base, branch: 'flowbench/r1', layout: RUN_LAYOUT });
    const ws = new Workspace(place);
    ws.linkRunFiles(place.checkout);
    writeFileSync(join(place.files, 'kept.md'), 'engine\n');
    const t = join(place.checkout, '.work', 'task-wt', 'r1', 'T2');
    sh(place.checkout, 'worktree', 'add', '-q', '-b', 'task/T2', t, 'HEAD');
    // written before the link: one new file, one the run's files already have
    mkdirSync(join(t, '.work', 'runs', 'r1', 'copies'), { recursive: true });
    writeFileSync(join(t, '.work', 'runs', 'r1', 'copies', 'new.md'), 'new\n');
    writeFileSync(join(t, '.work', 'runs', 'r1', 'kept.md'), 'stray\n');
    await ws.linkWorktrees();
    expect(readFileSync(join(place.files, 'copies', 'new.md'), 'utf8')).toBe('new\n');
    expect(readFileSync(join(place.files, 'kept.md'), 'utf8')).toBe('engine\n');
    expect(realpathSync(join(t, '.work', 'runs', 'r1'))).toBe(realpathSync(place.files));
    // nothing is overwritten: the file the run already had stays beside the link
    const left = readdirSync(join(t, '.work', 'runs')).filter((n) => n.startsWith('r1.unlinked-'));
    expect(left).toHaveLength(1);
    expect(readFileSync(join(t, '.work', 'runs', left[0] ?? '', 'kept.md'), 'utf8')).toBe('stray\n');
    // asked again, nothing changes; the person's clone gets no link
    await ws.linkWorktrees();
    expect(existsSync(join(c.clone, '.work', 'runs', 'r1'))).toBe(false);
  });

  it('answers the same folder when asked again, and refuses one on another branch', async () => {
    const c = clone();
    const a = await makeRunPlace(c.clone, c.dir, 'r1', { base: c.base, branch: 'flowbench/r1', layout: RUN_LAYOUT });
    expect(await makeRunPlace(c.clone, c.dir, 'r1', { base: c.base, branch: 'flowbench/r1', layout: RUN_LAYOUT })).toEqual(a);
    await expect(makeRunPlace(c.clone, c.dir, 'r1', { base: c.base, branch: 'other', layout: RUN_LAYOUT })).rejects.toThrow(/is on flowbench\/r1, not the run branch other/);
  });

  it('takes a branch left at the base by a cut-off start, and refuses one that moved', async () => {
    const c = clone();
    sh(c.clone, 'branch', 'flowbench/r1', c.base);
    expect((await makeRunPlace(c.clone, c.dir, 'r1', { base: c.base, branch: 'flowbench/r1', layout: RUN_LAYOUT })).checkout).toBe(join(c.dir, 'checkout'));
    const d = clone();
    sh(d.clone, 'checkout', '-qb', 'theirs');
    writeFileSync(join(d.clone, 'x.md'), 'x');
    sh(d.clone, 'add', '-A');
    sh(d.clone, 'commit', '-qm', 'x');
    sh(d.clone, 'checkout', '-q', 'main');
    await expect(makeRunPlace(d.clone, d.dir, 'r1', { base: d.base, branch: 'theirs', layout: RUN_LAYOUT })).rejects.toThrow(/already exists .* and has moved/);
  });

  it('refuses a clone that is not there, a base it lacks, and a base that is not a full id', async () => {
    const c = clone();
    await expect(makeRunPlace(join(c.clone, 'gone'), c.dir, 'r1', { base: c.base, branch: 'b', layout: RUN_LAYOUT })).rejects.toThrow(/clone .* is not there/);
    await expect(makeRunPlace(c.clone, c.dir, 'r1', { base: 'f'.repeat(40), branch: 'b', layout: RUN_LAYOUT })).rejects.toThrow(/has no commit/);
    await expect(makeRunPlace(c.clone, c.dir, 'r1', { base: 'HEAD', branch: 'b', layout: RUN_LAYOUT })).rejects.toThrow(/only from a full commit id/);
  });

  it('names a failure to tell whether the branch exists', async () => {
    const c = clone();
    const fake: Git = (cwd, args) => (args[0] === 'rev-parse' && args.includes(`refs/heads/b`) ? Promise.resolve({ code: 128, stdout: '', stderr: 'broken' }) : git(cwd, args));
    await expect(makeRunPlace(c.clone, c.dir, 'r1', { base: c.base, branch: 'b', layout: RUN_LAYOUT }, fake)).rejects.toThrow(/Could not tell whether .* has a branch b: broken/);
  });

  it('removes the folder and the worktrees git knows of, keeping branches unless they are named (ES26)', async () => {
    const c = clone();
    const place = await makeRunPlace(c.clone, c.dir, 'r1', { base: c.base, branch: 'flowbench/r1', layout: RUN_LAYOUT });
    const ws = new Workspace(place);
    await ws.worktree('main:write', 1);
    expect(await removeRunPlace(c.clone, c.dir, [])).toEqual({ files: true, branches: [] });
    expect(existsSync(c.dir)).toBe(false);
    // git forgot the worktrees, and the branches stay, holding the run's work
    expect(sh(c.clone, 'worktree', 'list', '--porcelain')).not.toContain(c.dir);
    expect(sh(c.clone, 'branch', '--list', 'flowbench/*').trim().split('\n').length).toBe(2);
    // asked again with the branches: no folder now, both branches go, a branch already gone is passed by
    expect(await removeRunPlace(c.clone, c.dir, ['flowbench/r1', 'flowbench/r1-main-write-a1', 'flowbench/never'])).toEqual({ files: false, branches: ['flowbench/r1', 'flowbench/r1-main-write-a1'] });
    expect(sh(c.clone, 'branch', '--list', 'flowbench/*').trim()).toBe('');
    expect(sh(c.clone, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('main');
  });

  it('refuses branches with no clone, names a branch git will not delete, and still removes a folder with no clone', async () => {
    const c = clone();
    await makeRunPlace(c.clone, c.dir, 'r1', { base: c.base, branch: 'flowbench/r1', layout: RUN_LAYOUT });
    await expect(removeRunPlace(undefined, c.dir, ['flowbench/r1'])).rejects.toThrow(/no clone of the run's repository, so it cannot delete its branches \(flowbench\/r1\)/);
    expect(existsSync(c.dir)).toBe(true);
    // the branch the clone has checked out cannot be deleted: named, with what git said
    await expect(removeRunPlace(c.clone, c.dir, ['main'])).rejects.toThrow(/Could not delete the branch main: /);
    const fake: Git = (cwd, args) => (args[0] === 'rev-parse' ? Promise.resolve({ code: 128, stdout: '', stderr: 'broken' }) : git(cwd, args));
    await expect(removeRunPlace(c.clone, c.dir, ['flowbench/r1'], fake)).rejects.toThrow(/Could not tell whether .* has a branch flowbench\/r1: broken/);
    const d = clone();
    mkdirSync(join(d.dir, 'files'), { recursive: true });
    expect(await removeRunPlace(undefined, d.dir, [])).toEqual({ files: true, branches: [] });
    expect(await removeRunPlace(join(d.clone, 'gone'), d.dir, [])).toEqual({ files: false, branches: [] });
  });
});
