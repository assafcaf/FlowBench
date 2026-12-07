/**
 * ADR-0049 amendment 2: FlowBench's run files never travel on a branch of the run. An agent that
 * force-adds `.work/` halts at its own step, naming the commit and the files; "Remove them from the
 * branch and continue" commits their removal as the person and the step goes on; a worktree, an
 * integration and the mirror each refuse a branch that tracks them.
 */
import { existsSync, lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RunFilesOnBranch, type Run } from '@flowbench/engine';
import { describe, expect, it } from 'vitest';
import { SOURCE_REMOTE, SqliteLogStore, Workspace, holdRunFiles, mirrorBranch, nodeWorkers, runFilesOn, type TurnRunner } from '../src/index.js';
import { TOOLS, agent, pinOf, plan, present, repo, runWith, sh, tmp } from './support.js';

const DANA = { name: 'Dana Q', email: 'dana@example.com' };
const halted = (run: Run) => [...run.state.insts.values()].filter((i) => i.status === 'halted');
/** `git add -f .work; git commit`, as the agent in QA P15-4 did. */
const forceAdd = (dir: string, what = 'keep my notes', path = '.work'): void => {
  sh(dir, 'add', '-f', path);
  sh(dir, 'commit', '-qm', what);
};
const tracksRunFiles = (dir: string, ref = 'HEAD'): string[] => sh(dir, 'ls-tree', '-r', '--name-only', ref, '--', '.work').split('\n').filter(Boolean);

describe("FlowBench's run files on a branch of the run (ADR-0049 amendment 2)", () => {
  it('after a turn: the step whose agent force-added them halts naming them; removing them commits as the person and the run goes on, its worktree linked', async () => {
    const place = repo();
    const { dir } = place;
    const calls: Record<string, number> = {};
    const pushes: string[] = [];
    const runner: TurnRunner = (c) => {
      calls[c.agent] = (calls[c.agent] ?? 0) + 1;
      if (c.agent === 'a-a') {
        mkdirSync(place.files, { recursive: true });
        writeFileSync(join(place.files, 'plan.md'), 'the plan\n');
        writeFileSync(join(c.cwd, 'a.md'), 'a\n');
        forceAdd(c.cwd);
      } else writeFileSync(join(c.cwd, 'b.md'), 'b\n');
      return Promise.resolve({ stopReason: 'end_turn', last: 'Done.', session: `s-${c.inst}` });
    };
    // the mirror the engine server gives: it never pushes a branch that tracks run files
    const mirror = async () => {
      await holdRunFiles(dir, place.base, 'refs/heads/run-1', 'run-1');
      pushes.push(sh(dir, 'rev-parse', 'run-1').trim());
    };
    const p = plan(
      [
        agent('a', { brief: { text: 'Write a.', outputs: ['a.md'], checks: [], params: [] } }),
        agent('b', { worktree: true, commit: true, brief: { text: 'Write b.', outputs: ['b.md'], checks: [], params: [] } }),
      ],
      [['a'], ['b']],
    );
    const run = runWith('r1', { log: new SqliteLogStore(':memory:'), workers: nodeWorkers({ place, runner, tools: TOOLS, mirror }) });
    await run.open();
    await run.start({ plan: p, ...pinOf(place), versionHash: 'h', workflow: 'main', inputs: {} });
    await run.settled();
    const st = present(run.state.insts.get('main:a'), 'step a');
    const h = present(st.halt, 'step a to halt');
    const added = sh(dir, 'log', '-1', '--format=%h').trim();
    expect(h.kind).toBe('worker');
    // everything `git add -f .work` took: the kit, the ignore file, the run's own files
    expect(h.why).toBe(`a-a committed FlowBench's run files to the run's branch (commit ${added}: .work/.gitignore, .work/engine/fb.sh, .work/runs/r1/plan.md, …).`);
    expect(h.tracked).toMatchObject({ branch: 'run-1', paths: expect.arrayContaining(['.work/engine/fb.sh', '.work/runs/r1/plan.md', '.work/runs/r1/run.env']) as unknown });
    expect(halted(run)).toHaveLength(1);
    expect(pushes).toEqual([]);
    // the only way on is to take them off: Retry would meet them again
    await expect(run.resumeHalt({ halt: h.id, action: 'retry' })).rejects.toThrow(/goes on by untrack/);

    await run.resumeHalt({ halt: h.id, action: 'untrack', author: DANA });
    await run.settled();
    expect(halted(run).map((i) => i.halt?.why)).toEqual([]);
    expect(run.state.ended?.result).toBe('success');
    // a forward commit by the person, FlowBench its committer; history kept; the files still on disk
    const removal = present(sh(dir, 'log', '--format=%H|%an <%ae>|%cn|%s', 'run-1').split('\n').find((l) => l.includes('Stop tracking')), 'the removal commit');
    expect(removal).toMatch(/\|Dana Q <dana@example\.com>\|FlowBench\|Stop tracking FlowBench's run files \(added in [0-9a-f]{7}\)$/);
    expect(sh(dir, 'log', '--format=%s', 'run-1')).toContain('keep my notes');
    expect(tracksRunFiles(dir, 'run-1')).toEqual([]);
    expect(existsSync(join(place.files, 'plan.md'))).toBe(true);
    // a's turn stood: it was not asked again; b's worktree laid its link, and the mirror pushed after
    expect(calls).toEqual({ 'a-a': 1, 'a-b': 1 });
    const wt = present(run.state.insts.get('main:b')?.cwd, "b's worktree");
    expect(lstatSync(join(wt, '.work', 'runs', 'r1')).isSymbolicLink()).toBe(true);
    expect(pushes.length).toBeGreaterThan(0);
  });

  it('before a worktree is added and before a branch is integrated: refused naming them; the removal lets both go on', async () => {
    const p = repo();
    const ws = new Workspace(p);
    // b: a worktree branch an agent force-added run files on
    const b = await ws.perform({ kind: 'worktree', inst: 'main:w', attempt: 1 });
    if (b.kind !== 'worktree') throw new Error('expected a worktree');
    mkdirSync(join(b.dir, '.work', 'runs', 'r1'), { recursive: true });
    writeFileSync(join(b.dir, 'w.md'), 'w\n');
    writeFileSync(join(b.dir, '.work', 'engine-note.md'), 'mine\n');
    forceAdd(b.dir);
    const into = ws.perform({ kind: 'integrate', inst: 'main:w', branches: [b.branch] });
    await expect(into).rejects.toBeInstanceOf(RunFilesOnBranch);
    await expect(into).rejects.toMatchObject({ tracked: { branch: b.branch, paths: expect.arrayContaining(['.work/engine-note.md']) as unknown } });
    expect(sh(p.dir, 'log', '-1', '--format=%s').trim()).toBe('base');
    expect(await ws.perform({ kind: 'work', untrack: { branch: b.branch, author: DANA } })).toMatchObject({ kind: 'work', commit: sh(b.dir, 'rev-parse', 'HEAD').trim() });
    expect(await ws.perform({ kind: 'integrate', inst: 'main:w', branches: [b.branch] })).toEqual({ kind: 'integrate', ok: true });
    expect(tracksRunFiles(p.dir)).toEqual([]);

    // the run branch itself: no worktree is made from it until they are off
    writeFileSync(join(p.dir, '.work', 'run.env'), 'run=r1\n');
    forceAdd(p.dir, 'keep my notes', '.work/run.env');
    const add = ws.perform({ kind: 'worktree', inst: 'main:x', attempt: 1 });
    await expect(add).rejects.toMatchObject({ tracked: { branch: 'run-1', paths: expect.arrayContaining(['.work/run.env']) as unknown } });
    expect(existsSync(join(p.worktrees, 'main-x-a1'))).toBe(false);
    // the repository's own author when none is given
    await ws.perform({ kind: 'work', untrack: { branch: 'run-1' } });
    expect(sh(p.dir, 'log', '-1', '--format=%an <%ae>').trim()).toBe('t <t@t>');
    expect(await ws.perform({ kind: 'worktree', inst: 'main:x', attempt: 1 })).toMatchObject({ kind: 'worktree' });
  });

  it('what the base already tracked under .work/ is the repository’s own, never counted; untrack with nothing to take off, or nobody to author it, is refused', async () => {
    const p = repo();
    // the repository's own .work file, in its base
    sh(p.dir, 'checkout', '-q', 'main');
    mkdirSync(join(p.dir, '.work'), { recursive: true });
    writeFileSync(join(p.dir, '.work', 'theirs.md'), 'theirs\n');
    forceAdd(p.dir, 'their own');
    const base = sh(p.dir, 'rev-parse', 'HEAD').trim();
    sh(p.dir, 'checkout', '-q', '-B', 'run-1');
    const place = { ...p, base };
    expect(await runFilesOn(p.dir, base, 'HEAD', 'run-1')).toBeUndefined();
    const ws = new Workspace(place);
    await expect(ws.perform({ kind: 'work', untrack: { branch: 'run-1' } })).rejects.toThrow(/tracks none of FlowBench's run files/);
    await expect(ws.perform({ kind: 'work', untrack: { branch: 'elsewhere' } })).rejects.toThrow(/No folder of this run is on elsewhere/);
    writeFileSync(join(p.dir, '.work', 'ours.md'), 'ours\n');
    forceAdd(p.dir);
    sh(p.dir, 'config', '--unset', 'user.name');
    await expect(ws.perform({ kind: 'work', untrack: { branch: 'run-1' } })).rejects.toThrow(/name no author/);
    expect(await ws.runFiles()).toMatchObject({ paths: ['.work/ours.md'] });
  });

  it('names at most the first files, and counts the rest', async () => {
    const p = repo();
    mkdirSync(join(p.dir, '.work', 'many'), { recursive: true });
    for (let i = 0; i < 25; i++) writeFileSync(join(p.dir, '.work', 'many', `f${String(i).padStart(2, '0')}.md`), `${String(i)}\n`);
    forceAdd(p.dir);
    const t = present(await runFilesOn(p.dir, p.base, 'HEAD', 'run-1'), 'the run files');
    expect(t.paths).toHaveLength(20);
    expect(t.more).toBe(5);
    expect(t.all).toHaveLength(25);
  });

  it('the mirror never pushes a branch that tracks them; once they are off it does', async () => {
    const p = repo();
    const source = tmp('fb-source-');
    sh(source, 'init', '-q', '--bare');
    sh(p.dir, 'remote', 'add', SOURCE_REMOTE, source);
    sh(p.dir, 'checkout', '-q', '-b', 'flowbench/r1');
    mkdirSync(join(p.dir, '.work'), { recursive: true });
    writeFileSync(join(p.dir, '.work', 'x.md'), 'x\n');
    forceAdd(p.dir);
    await expect(mirrorBranch(p.dir, source, 'flowbench/r1', undefined, p.base)).rejects.toBeInstanceOf(RunFilesOnBranch);
    expect(sh(source, 'branch', '--list').trim()).toBe('');
    await new Workspace(p).perform({ kind: 'work', untrack: { branch: 'flowbench/r1', author: DANA } });
    await mirrorBranch(p.dir, source, 'flowbench/r1', undefined, p.base);
    expect(sh(source, 'rev-parse', 'flowbench/r1').trim()).toBe(sh(p.dir, 'rev-parse', 'HEAD').trim());
  });
});
