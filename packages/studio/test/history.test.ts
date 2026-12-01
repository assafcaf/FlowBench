/**
 * Run history (docs/runs-history.md): titles, numbers, the search query, and what Delete removes
 * from a real git repo (run branch, agent worktrees and branches, run files).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { deleteOnDisk, deletePlan, matchRun, number, ownedBranches, parseQuery, realPath, requestOf, runTitle, type RunRecord, type RunSummary } from '../src/index.js';

const TMP = realPath(mkdtempSync(join(tmpdir(), 'fb-hist-')));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

const rec = (o: Partial<RunRecord>): RunRecord => ({ v: 1, rid: 'abc123-r', runId: 'r', folder: TMP, command: '/feature', skill: 's', workflowId: 'main', agent: 'claude', startedAt: '2026-11-30T07:00:00Z', items: [], ...o });

describe('titles and numbers', () => {
  it('a title is the first line with words in it, markdown marks dropped, cut at 80', () => {
    expect(runTitle({ request: '# Add CSV export to reports\n\nUsers want…' })).toBe('Add CSV export to reports');
    // the whole request stays on the run: the title is only its summary
    expect(requestOf({ empty: ' ', request: '# Add CSV export\n\nUsers want it.\n' })).toBe('# Add CSV export\n\nUsers want it.');
    expect(runTitle({ request: '\n---\n- **Fix** the `login` loop' })).toBe('Fix the login loop');
    expect(runTitle({ request: 'Ticket:\nPAD-12 retry on timeout' })).toBe('PAD-12 retry on timeout');
    expect(runTitle({ request: 'x'.repeat(200) })!.length).toBe(64);
    expect(runTitle({ request: 'I need a way to see all the shows in Tel Aviv every day, with details and a link to buy tickets' })).toBe('See all the shows in Tel Aviv every day');
    expect(runTitle({ request: 'implement a pythin based snake game wiht pythion, dont ask me questions, do it all' })).toBe('Implement a pythin based snake game wiht pythion');
    expect(runTitle({})).toBeUndefined();
  });

  it('numbers per project and workflow in start order, after the highest; a number is never reused', () => {
    const rs = [
      rec({ rid: 'a', startedAt: '2026-11-30T09:00:00Z' }),
      rec({ rid: 'b', startedAt: '2026-11-30T08:00:00Z' }),
      rec({ rid: 'c', startedAt: '2026-11-30T08:30:00Z', workflowId: 'other' }),
      rec({ rid: 'd', startedAt: '2026-11-30T07:00:00Z', project: 'p' }),
    ];
    number(rs);
    expect(rs.map((r) => [r.rid, r.n])).toEqual([['a', 2], ['b', 1], ['c', 1], ['d', 1]]);
    // b deleted, a new run: #3, not #2 again
    const next = [rs[0]!, rec({ rid: 'e', startedAt: '2026-11-30T10:00:00Z' })];
    number(next);
    expect(next[1]!.n).toBe(3);
  });
});

describe('search', () => {
  const s: RunSummary = { rid: 'abc123-feature-1', runId: 'feature-1', folder: '/x/mini-repo', folderName: 'mini-repo', command: '/feature', workflow: 'Feature', branch: 'flowbench/feature-1', state: 'failed', startedAt: 'x', open: 0, workflowId: 'main', title: 'Add CSV export', n: 7 };

  it('parses words and is:/workflow:/repo:/branch: tokens, quoted values too', () => {
    expect(parseQuery('is:failed workflow:"Feature build" csv "two words" note:x')).toEqual({ words: ['csv', 'two words', 'note:x'], is: ['failed'], workflow: ['feature build'], repo: [], branch: [] });
    expect(parseQuery('is:needs is:waiting').is).toEqual(['needs-you']);
  });

  it('matches the row first; otherwise says where: input, your answer, transcript', () => {
    expect(matchRun(s, parseQuery('csv #7'))).toEqual({});
    expect(matchRun(s, parseQuery('is:done'))).toBeUndefined();
    expect(matchRun(s, parseQuery('repo:mini is:failed'))).toEqual({});
    expect(matchRun(s, parseQuery('pagination'), { inputs: { request: 'Add CSV export, with pagination on big reports' } })).toEqual({ match: { where: 'Input', text: 'Add CSV export, with pagination on big reports' } });
    expect(matchRun(s, parseQuery('flaky'), { answers: ['Retry, the test is flaky'] })?.match?.where).toBe('Your answer');
    let read = 0;
    const transcript = () => (read++, ['npm test', 'TypeError: cannot read x of undefined']);
    expect(matchRun(s, parseQuery('typeerror'), { transcript })?.match).toEqual({ where: 'Transcript', text: 'TypeError: cannot read x of undefined' });
    expect(matchRun(s, parseQuery('csv'), { transcript })).toEqual({});
    expect(read).toBe(1); // the transcript is read only when the row and inputs did not match
    expect(matchRun(s, parseQuery('nowhere'), { transcript })).toBeUndefined();
  });
});

describe('delete', { timeout: 60_000 }, () => { // real git: worktrees and branches, slow on Windows CI
  it('owns its run branch and its agents\' branches, not a run that started in the same second', () => {
    const bs = ['flowbench/f-1', 'flowbench/f-1-main.impl-1', 'flowbench/f-1-2', 'flowbench/f-1-2-main.impl-1', 'flowbench/f-10', 'main'];
    expect(ownedBranches('f-1', ['f-1', 'f-1-2'], bs)).toEqual(['flowbench/f-1', 'flowbench/f-1-main.impl-1']);
    expect(ownedBranches('f-1', ['f-1'], bs)).toEqual(['flowbench/f-1', 'flowbench/f-1-main.impl-1']);
    expect(ownedBranches('f-1-2', ['f-1', 'f-1-2'], bs)).toEqual(['flowbench/f-1-2', 'flowbench/f-1-2-main.impl-1']);
  });

  const g = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  function repo(): { dir: string; r: RunRecord } {
    const dir = join(TMP, `repo${Math.random().toString(16).slice(2, 8)}`);
    mkdirSync(dir);
    g(dir, 'init', '-q');
    g(dir, 'symbolic-ref', 'HEAD', 'refs/heads/main'); // git 2.23 has no init -b
    g(dir, 'config', 'user.email', 't@t');
    g(dir, 'config', 'user.name', 't');
    writeFileSync(join(dir, '.gitignore'), '.work/\n');
    writeFileSync(join(dir, 'a.txt'), 'a\n');
    g(dir, 'add', '-A');
    g(dir, 'commit', '-qm', 'init');
    g(dir, 'checkout', '-qb', 'flowbench/feature-1');
    const run = join(dir, '.work', 'runs', 'feature-1');
    mkdirSync(run, { recursive: true });
    writeFileSync(join(run, 'run.env'), 'command=feature\nbranch=flowbench/feature-1\nbase=main\n');
    mkdirSync(join(dir, '.work', 'runs', 'feature-1-2'));
    g(dir, 'branch', 'flowbench/feature-1-2');
    g(dir, 'worktree', 'add', '-q', '-b', 'flowbench/feature-1-main.impl-1', join(dir, '.work', 'wt', 'feature-1', 'main.impl-1'), 'HEAD');
    writeFileSync(join(dir, '.work', 'wt', 'feature-1', 'main.impl-1', 'wip.txt'), 'not committed\n');
    return { dir, r: rec({ rid: 'abc123-feature-1', runId: 'feature-1', folder: dir }) };
  }

  it('plans the run files, its worktree (with its uncommitted files) and its branches; the checked-out one switches to the base', () => {
    const { dir, r } = repo();
    const p = deletePlan(r, { working: false, folderName: 'repo' });
    expect(p.blocked).toBeUndefined();
    expect(p.runFiles).toBe('.work/runs/feature-1');
    expect(p.worktrees).toEqual([{ path: '.work/wt/feature-1/main.impl-1', branch: 'flowbench/feature-1-main.impl-1', dirty: 1 }]);
    expect(p.branches.map((b) => [b.name, b.into, b.merged, !!b.current])).toEqual([
      ['flowbench/feature-1', 'main', true, true],
      ['flowbench/feature-1-main.impl-1', 'flowbench/feature-1', true, false],
    ]);
    expect(p.switchTo).toBe('main');
    expect(deletePlan(r, { working: true, folderName: 'repo' }).blocked).toMatch(/Stop it first/);
    // nothing changed by planning
    expect(existsSync(join(dir, '.work', 'runs', 'feature-1'))).toBe(true);
  });

  it('keeps the branches by default; with branches, checks out the base and deletes only its own', () => {
    const { dir, r } = repo();
    const keep = deleteOnDisk(r, deletePlan(r, { working: false, folderName: 'repo' }), { branches: false });
    expect(keep.errors).toEqual([]);
    expect(keep.removed).toEqual(['.work/wt/feature-1/main.impl-1', '.work/runs/feature-1']);
    expect(keep.kept).toEqual(['flowbench/feature-1', 'flowbench/feature-1-main.impl-1']);
    expect(existsSync(join(dir, '.work', 'wt', 'feature-1'))).toBe(false);
    expect(g(dir, 'branch', '--format=%(refname:short)').trim().split('\n').sort()).toEqual(['flowbench/feature-1', 'flowbench/feature-1-2', 'flowbench/feature-1-main.impl-1', 'main']);

    const { dir: d2, r: r2 } = repo();
    const all = deleteOnDisk(r2, deletePlan(r2, { working: false, folderName: 'repo' }), { branches: true });
    expect(all.errors).toEqual([]);
    expect(all.removed).toContain('flowbench/feature-1');
    expect(g(d2, 'symbolic-ref', '--short', 'HEAD').trim()).toBe('main');
    expect(g(d2, 'branch', '--format=%(refname:short)').trim().split('\n').sort()).toEqual(['flowbench/feature-1-2', 'main']);
  });

  it("a run with its own worktree (.work/run-wt/<id>): it goes too, last, and its branch can then be deleted", () => {
    const dir = join(TMP, `rwt${Math.random().toString(16).slice(2, 8)}`);
    mkdirSync(dir);
    g(dir, 'init', '-q');
    g(dir, 'symbolic-ref', 'HEAD', 'refs/heads/main'); // git 2.23 has no init -b
    g(dir, 'config', 'user.email', 't@t');
    g(dir, 'config', 'user.name', 't');
    writeFileSync(join(dir, '.gitignore'), '.work/\n');
    g(dir, 'add', '-A');
    g(dir, 'commit', '-qm', 'init');
    const wt = join(dir, '.work', 'run-wt', 'feature-9');
    g(dir, 'worktree', 'add', '-q', '-b', 'flowbench/feature-9', wt, 'HEAD');
    g(wt, 'worktree', 'add', '-q', '-b', 'flowbench/feature-9-main.impl-1', join(dir, '.work', 'wt', 'feature-9', 'main.impl-1'), 'HEAD');
    writeFileSync(join(wt, 'wip.txt'), 'x\n');
    const run = join(dir, '.work', 'runs', 'feature-9');
    mkdirSync(run, { recursive: true });
    writeFileSync(join(run, 'run.env'), 'command=feature\nbranch=flowbench/feature-9\nbase=main\nworktree=.work/run-wt/feature-9\n');
    const r = rec({ rid: 'abc123-feature-9', runId: 'feature-9', folder: dir });
    const p = deletePlan(r, { working: false, folderName: 'repo' });
    expect(p.worktrees).toEqual([
      { path: '.work/wt/feature-9/main.impl-1', branch: 'flowbench/feature-9-main.impl-1', dirty: 0 },
      { path: '.work/run-wt/feature-9', branch: 'flowbench/feature-9', dirty: 1, run: true },
    ]);
    expect(p.switchTo).toBeUndefined(); // the main checkout is on main
    const res = deleteOnDisk(r, p, { branches: true });
    expect(res.errors).toEqual([]);
    expect(existsSync(wt)).toBe(false);
    expect(g(dir, 'branch', '--format=%(refname:short)').trim()).toBe('main');
    expect(g(dir, 'worktree', 'list').trim().split('\n')).toHaveLength(1);
  });

  it('a dirty checkout on the run branch keeps the branches, and says why', () => {
    const { dir, r } = repo();
    writeFileSync(join(dir, 'a.txt'), 'changed\n');
    const p = deletePlan(r, { working: false, folderName: 'repo' });
    expect(p.keepBranches).toMatch(/1 uncommitted change\. Commit or stash/);
    expect(p.switchTo).toBeUndefined();
  });
});
