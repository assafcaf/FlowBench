/**
 * ADR-0049 amendment 3: the run checkout stays on the run branch. An agent that switches it halts
 * its own step, naming both branches and what the other one holds; "Put the checkout back on the
 * run branch and run <step> again" switches back (never forced, refused on uncommitted changes) and
 * does the step again; a commit, a worktree, a save, an integration and the mirror each refuse a
 * checkout of the run that is not on its branch.
 */
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CheckoutOffBranch, haltActions, type Run } from '@flowbench/engine';
import { describe, expect, it } from 'vitest';
import { SqliteLogStore, Workspace, holdBranch, mirrorBranch, nodeWorkers, offBranchOf, type TurnRunner } from '../src/index.js';
import { TOOLS, agent, checkStep, dress, pinOf, plan, present, repo, runWith, sh, tmp } from './support.js';

const halted = (run: Run) => [...run.state.insts.values()].filter((i) => i.status === 'halted');
const branchOf = (dir: string): string => sh(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim();
/** What an agent in QA's grill run did: a branch of its own in the shared checkout, and a commit there. */
const strays = (dir: string, branch = 'tests/x'): void => {
  sh(dir, 'checkout', '-q', '-b', branch);
  writeFileSync(join(dir, 'stray.md'), 'stray\n');
  sh(dir, 'add', 'stray.md');
  sh(dir, 'commit', '-qm', 'on my own branch');
};

describe('the run checkout stays on the run branch (ADR-0049 amendment 3)', () => {
  it('after a turn: the step whose agent switched the checkout halts naming both branches; rebranch refuses a dirty checkout, then switches back and runs the step again', async () => {
    const place = repo();
    const { dir } = place;
    let turns = 0;
    const runner: TurnRunner = (c) => {
      turns++;
      writeFileSync(join(c.cwd, 'a.md'), `a ${String(turns)}\n`);
      if (turns === 1) strays(c.cwd);
      return Promise.resolve({ stopReason: 'end_turn', last: 'Done.', session: `s-${c.inst}` });
    };
    const p = plan([agent('a', { commit: true, brief: { text: 'Write a.', outputs: ['a.md'], checks: [], params: [] } })], [['a']]);
    const run = runWith('r1', { log: new SqliteLogStore(':memory:'), workers: nodeWorkers({ place, runner, tools: TOOLS }) });
    await run.open();
    await run.start({ plan: p, ...pinOf(place), versionHash: 'h', workflow: 'main', inputs: {} });
    await run.settled();
    // the turn's own result names where it left the checkout
    const turn = present(run.state.insts.get('main:a')?.turn, "a's turn");
    expect(turn.head?.branch).toBe('tests/x');
    expect(turn.offBranch).toEqual({ expected: 'run-1', on: 'tests/x', commits: 1 });
    const h = present(run.state.insts.get('main:a')?.halt, 'step a to halt');
    expect(h).toMatchObject({ kind: 'worker', offBranch: { expected: 'run-1', on: 'tests/x', commits: 1 } });
    expect(h.why).toBe('a ended with the run checkout on tests/x, not on the run branch run-1. tests/x holds 1 commit run-1 does not; it is left as it is.');
    expect(halted(run)).toHaveLength(1);
    // the only way on is to put it back: Retry would meet the same checkout
    await expect(run.resumeHalt({ halt: h.id, action: 'retry' })).rejects.toThrow(/goes on by rebranch/);

    // uncommitted work on the other branch (the turn's own output too) is never carried over or dropped: refused, named
    writeFileSync(join(dir, 'half.md'), 'half\n');
    await expect(run.resumeHalt({ halt: h.id, action: 'rebranch' })).rejects.toMatchObject({ code: 'refused', message: expect.stringMatching(/^The checkout was not put back on run-1: The checkout has uncommitted changes \(a\.md, half\.md\)/) as unknown });
    expect(branchOf(dir)).toBe('tests/x');
    expect(halted(run)).toHaveLength(1);
    // the person looks, and clears what the turn left uncommitted (its output too) off the checkout
    rmSync(join(dir, 'half.md'));
    rmSync(join(dir, 'a.md'));

    await run.resumeHalt({ halt: h.id, action: 'rebranch' });
    await run.settled();
    expect(halted(run)).toEqual([]);
    expect(run.state.ended?.result).toBe('success');
    // the step went again from its brief, on the run branch; the other branch is left as it was
    expect(turns).toBe(2);
    expect(branchOf(dir)).toBe('run-1');
    expect(sh(dir, 'log', '-1', '--format=%s', 'tests/x').trim()).toBe('on my own branch');
    expect(sh(dir, 'ls-tree', '--name-only', 'run-1', '--', 'stray.md').trim()).toBe('');
  });

  it('a check step that switched the checkout halts, whatever it answered', async () => {
    const place = repo();
    // the dressed check, as a workflow could write it: it passes, and leaves the checkout elsewhere
    dress(place.dir, { 'check-notes': { file: '.flowbench/scripts/check-notes.sh', body: 'git checkout -q -b tests/y\necho ok\n' } });
    sh(place.dir, 'add', '-A');
    sh(place.dir, 'commit', '-qm', 'a check that switches');
    const runner: TurnRunner = () => Promise.resolve({ stopReason: 'end_turn', last: 'Done.' });
    const run = runWith('r1', { log: new SqliteLogStore(':memory:'), workers: nodeWorkers({ place, runner, tools: TOOLS }) });
    await run.open();
    await run.start({ plan: plan([checkStep('c', [])], [['c']]), ...pinOf(place), versionHash: 'h', workflow: 'main', inputs: {} });
    await run.settled();
    const h = present(run.state.insts.get('main:c')?.halt, 'step c to halt');
    expect(h).toMatchObject({ kind: 'worker', offBranch: { expected: 'run-1', on: 'tests/y', commits: 0 } });
    expect(h.why).toBe('Notes there? ended with the run checkout on tests/y, not on the run branch run-1.');
    expect(run.state.ended).toBeUndefined();
  });

  it('a commit, a worktree and an integration each refuse a run checkout off the run branch, and touch nothing', async () => {
    const p = repo();
    const ws = new Workspace(p);
    const w = await ws.perform({ kind: 'worktree', inst: 'main:w', attempt: 1 });
    if (w.kind !== 'worktree') throw new Error('expected a worktree');
    writeFileSync(join(w.dir, 'w.md'), 'w\n');
    await ws.perform({ kind: 'save', inst: 'main:w', message: 'w', cwd: w.dir });
    strays(p.dir);
    const at = sh(p.dir, 'rev-parse', 'HEAD').trim();
    writeFileSync(join(p.dir, 'more.md'), 'more\n');
    const off = { expected: 'run-1', on: 'tests/x', commits: 1 };
    await expect(ws.perform({ kind: 'commit', message: 'before' })).rejects.toMatchObject({ offBranch: off, message: 'The run checkout is on tests/x, not on the run branch run-1. tests/x holds 1 commit run-1 does not; it is left as it is.' });
    await expect(ws.perform({ kind: 'worktree', inst: 'main:v', attempt: 1 })).rejects.toBeInstanceOf(CheckoutOffBranch);
    expect(existsSync(join(p.worktrees, 'main-v-a1'))).toBe(false);
    await expect(ws.perform({ kind: 'integrate', inst: 'main:w', branches: [w.branch] })).rejects.toMatchObject({ offBranch: off });
    // the person's own commit of what the run left is a commit too
    await expect(ws.perform({ kind: 'work', commit: { message: 'mine' } })).rejects.toBeInstanceOf(CheckoutOffBranch);
    expect(sh(p.dir, 'rev-parse', 'HEAD').trim()).toBe(at);
    expect(sh(p.dir, 'log', '-1', '--format=%s', 'run-1').trim()).toBe('base');
  });

  it('a worktree its agent switched: its save and the integration of its branch refuse it, naming the worktree', async () => {
    const p = repo();
    const ws = new Workspace(p);
    const w = await ws.perform({ kind: 'worktree', inst: 'main:w', attempt: 1 });
    if (w.kind !== 'worktree') throw new Error('expected a worktree');
    writeFileSync(join(w.dir, 'w.md'), 'w\n');
    await ws.perform({ kind: 'save', inst: 'main:w', message: 'w', cwd: w.dir });
    strays(w.dir, 'tests/w');
    const save = ws.perform({ kind: 'save', inst: 'main:w', message: 'again', cwd: w.dir });
    await expect(save).rejects.toMatchObject({ offBranch: { expected: w.branch, on: 'tests/w', commits: 1 } });
    await expect(save).rejects.toThrow(`A worktree of the run is on tests/w, not on its branch ${w.branch}.`);
    // merged as it stands, the worktree's own branch would leave its stray commit out
    await expect(ws.perform({ kind: 'integrate', inst: 'main:w', branches: [w.branch] })).rejects.toMatchObject({ offBranch: { expected: w.branch, on: 'tests/w' } });
    expect(sh(p.dir, 'log', '-1', '--format=%s').trim()).toBe('base');
    // rebranch puts the worktree back too
    await ws.perform({ kind: 'work', rebranch: { branch: w.branch } });
    expect(branchOf(w.dir)).toBe(w.branch);
    expect(await ws.perform({ kind: 'integrate', inst: 'main:w', branches: [w.branch] })).toEqual({ kind: 'integrate', ok: true });
  });

  it('after a turn in its own worktree: a switched worktree halts its step naming both branches; a dirty one is refused naming its files and folder; put back, the step runs again (FLOW-133)', async () => {
    const place = repo();
    const { dir } = place;
    let turns = 0;
    let wt = '';
    const runner: TurnRunner = (c) => {
      turns++;
      wt = c.cwd;
      writeFileSync(join(c.cwd, 'a.md'), `a ${String(turns)}\n`);
      if (turns === 1) strays(c.cwd, 'tests/w');
      return Promise.resolve({ stopReason: 'end_turn', last: 'Done.', session: `s-${c.inst}` });
    };
    const p = plan([agent('a', { worktree: true, brief: { text: 'Write a.', outputs: ['a.md'], checks: [], params: [] } })], [['a']]);
    const run = runWith('r1', { log: new SqliteLogStore(':memory:'), workers: nodeWorkers({ place, runner, tools: TOOLS }) });
    await run.open();
    await run.start({ plan: p, ...pinOf(place), versionHash: 'h', workflow: 'main', inputs: {} });
    await run.settled();
    const own = 'flowbench/r1-main-a-a1';
    // the turn's result names where its worktree stands; the run checkout's own fields are clean
    const turn = present(run.state.insts.get('main:a')?.turn, "a's turn");
    expect(turn.worktree).toEqual({ head: { commit: sh(wt, 'rev-parse', 'HEAD').trim(), branch: 'tests/w' }, offBranch: { expected: own, on: 'tests/w', commits: 1 } });
    expect(turn.offBranch).toBeUndefined();
    expect(turn.head?.branch).toBe('run-1');
    const h = present(run.state.insts.get('main:a')?.halt, 'step a to halt');
    expect(h).toMatchObject({ kind: 'worker', offBranch: { expected: own, on: 'tests/w', commits: 1 } });
    expect(h.why).toBe(`a ended with its worktree on tests/w, not on its branch ${own}. tests/w holds 1 commit ${own} does not; it is left as it is.`);
    expect(haltActions(run.state, present(run.state.insts.get('main:a'), 'step a'))).toEqual([
      { action: 'rebranch', note: 'none' },
      { action: 'newWorktree', note: 'optional' },
    ]);
    await expect(run.resumeHalt({ halt: h.id, action: 'retry' })).rejects.toThrow(/goes on by rebranch or newWorktree/);

    // what the turn left uncommitted in the worktree is never carried over: refused, naming the files and the folder
    await expect(run.resumeHalt({ halt: h.id, action: 'rebranch' })).rejects.toMatchObject({ code: 'refused', message: `The checkout was not put back on ${own}: The worktree ${wt} has uncommitted changes (a.md). Commit or remove them on the branch it is on, then try again.` });
    expect(branchOf(wt)).toBe('tests/w');
    rmSync(join(wt, 'a.md'));

    await run.resumeHalt({ halt: h.id, action: 'rebranch' });
    await run.settled();
    expect(halted(run)).toEqual([]);
    expect(run.state.ended?.result).toBe('success');
    // the step went again from its brief, in the same worktree back on its own branch; the other branch is left as it was
    expect(turns).toBe(2);
    expect(branchOf(wt)).toBe(own);
    expect(sh(dir, 'log', '-1', '--format=%s', 'tests/w').trim()).toBe('on my own branch');
    expect(sh(dir, 'ls-tree', '--name-only', 'run-1', '--', 'stray.md').trim()).toBe('');
    expect(sh(dir, 'show', 'run-1:a.md')).toBe('a 2\n');
  });

  it('or the step starts again in a new worktree from the run branch; the switched, dirty one is left exactly as it was and never merged (ADR-0049 amendment 4, FLOW-136)', async () => {
    const place = repo();
    const { dir } = place;
    const at: string[] = [];
    const runner: TurnRunner = (c) => {
      at.push(c.cwd);
      writeFileSync(join(c.cwd, 'a.md'), `a ${String(at.length)}\n`);
      if (at.length === 1) {
        strays(c.cwd, 'tests/w');
        writeFileSync(join(c.cwd, 'half.md'), 'not saved\n');
      }
      return Promise.resolve({ stopReason: 'end_turn', last: 'Done.', session: `s-${c.inst}` });
    };
    const p = plan([agent('a', { worktree: true, brief: { text: 'Write a.', outputs: ['a.md'], checks: [], params: [] } })], [['a']]);
    const run = runWith('r1', { log: new SqliteLogStore(':memory:'), workers: nodeWorkers({ place, runner, tools: TOOLS }) });
    await run.open();
    await run.start({ plan: p, ...pinOf(place), versionHash: 'h', workflow: 'main', inputs: {} });
    await run.settled();
    const one = present(at[0], 'try 1');
    const own = 'flowbench/r1-main-a-a1';
    const h = present(run.state.insts.get('main:a')?.halt, 'step a to halt');
    const head1 = sh(one, 'rev-parse', 'HEAD').trim();
    // put back is refused while try 1 has uncommitted changes: the new worktree is the way on
    await expect(run.resumeHalt({ halt: h.id, action: 'rebranch' })).rejects.toMatchObject({ code: 'refused' });

    await run.resumeHalt({ halt: h.id, action: 'newWorktree', note: 'Stay on your own branch.' });
    await run.settled();
    expect(halted(run)).toEqual([]);
    expect(run.state.ended?.result).toBe('success');
    // try 2 ran in a new worktree on a new branch, made from the run branch
    const two = present(at[1], 'try 2');
    expect(two).not.toBe(one);
    expect(branchOf(two)).toBe('flowbench/r1-main-a-a2');
    expect(sh(dir, 'merge-base', '--is-ancestor', 'flowbench/r1-main-a-a2', 'run-1').length).toBe(0);
    expect(sh(dir, 'show', 'run-1:a.md')).toBe('a 2\n');
    // try 1's worktree is as the agent left it: its branch, its HEAD, its uncommitted files; none of it reached the run branch
    expect(branchOf(one)).toBe('tests/w');
    expect(sh(one, 'rev-parse', 'HEAD').trim()).toBe(head1);
    expect(sh(one, 'status', '--porcelain').split('\n').filter(Boolean).sort()).toEqual(['?? a.md', '?? half.md']);
    expect(sh(dir, 'rev-parse', '--verify', '-q', own).trim()).not.toBe('');
    expect(sh(dir, 'ls-tree', '--name-only', 'run-1', '--', 'stray.md', 'half.md').trim()).toBe('');
    // and putting it back is still refused, naming its files
    await expect(new Workspace(place).perform({ kind: 'work', rebranch: { branch: own } })).rejects.toThrow(/uncommitted changes \(a\.md, half\.md\)/);
    expect(branchOf(one)).toBe('tests/w');
  });

  it("a check that switches its step's worktree halts the step; a detached worktree is off too; a turn in the run checkout names no worktree (FLOW-133)", async () => {
    const place = repo();
    dress(place.dir, { 'check-notes': { file: '.flowbench/scripts/check-notes.sh', body: 'echo ok\n' }, detach: { file: '.flowbench/scripts/detach.sh', body: 'git checkout -q --detach\necho ok\n' } });
    sh(place.dir, 'add', '-A');
    sh(place.dir, 'commit', '-qm', 'a check that detaches');
    const runner: TurnRunner = (c) => {
      writeFileSync(join(c.cwd, `${c.inst.replace(':', '-')}.md`), 'x\n');
      return Promise.resolve({ stopReason: 'end_turn', last: 'Done.' });
    };
    const p = plan(
      [
        agent('a', { brief: { text: 'Write a.', outputs: ['main-a.md'], checks: [], params: [] } }),
        agent('b', { worktree: true, brief: { text: 'Write b.', outputs: ['main-b.md'], checks: [{ name: 'detach', script: 'detach', args: [] }], params: [] } }),
      ],
      [['a'], ['b']],
    );
    const run = runWith('r1', { log: new SqliteLogStore(':memory:'), workers: nodeWorkers({ place, runner, tools: TOOLS }) });
    await run.open();
    await run.start({ plan: p, ...pinOf(place), versionHash: 'h', workflow: 'main', inputs: {} });
    await run.settled();
    expect(present(run.state.insts.get('main:a')?.turn, "a's turn").worktree).toBeUndefined();
    const b = present(run.state.insts.get('main:b'), 'step b');
    // b's own turn left its worktree on its branch: the check is what moved it
    expect(present(b.turn, "b's turn").worktree).toMatchObject({ head: { branch: 'flowbench/r1-main-b-a1' } });
    const last = b.last?.kind === 'check' ? b.last : undefined;
    expect(present(last, "b's check").worktree).toMatchObject({ offBranch: { expected: 'flowbench/r1-main-b-a1', commits: 0 } });
    expect(last?.worktree?.head.branch).toBeUndefined();
    expect(last?.offBranch).toBeUndefined();
    const h = present(b.halt, 'step b to halt');
    expect(h).toMatchObject({ kind: 'worker', offBranch: { expected: 'flowbench/r1-main-b-a1' } });
    expect(h.why).toBe('b ended with its worktree on no branch, not on its branch flowbench/r1-main-b-a1.');
    expect(run.state.ended).toBeUndefined();
  });

  it('the mirror never shows the run branch while the run checkout is on another', async () => {
    const p = repo();
    const source = tmp('fb-source-');
    sh(source, 'init', '-q', '--bare');
    sh(p.dir, 'branch', '-m', 'run-1', 'flowbench/r1');
    strays(p.dir);
    await expect(mirrorBranch(p.dir, source, 'flowbench/r1', undefined, p.base, p.dir)).rejects.toMatchObject({ offBranch: { expected: 'flowbench/r1', on: 'tests/x', commits: 1 } });
    expect(sh(source, 'branch', '--list').trim()).toBe('');
    sh(p.dir, 'switch', '-q', 'flowbench/r1');
    await mirrorBranch(p.dir, source, 'flowbench/r1', undefined, p.base, p.dir);
    expect(sh(source, 'rev-parse', 'flowbench/r1').trim()).toBe(sh(p.dir, 'rev-parse', 'HEAD').trim());
  });

  it('a worktree its agent switched: asked again for the same attempt, it fails off its branch, so the halt offers to put it back (FLOW-133)', async () => {
    const p = repo();
    const ws = new Workspace(p);
    const w = await ws.perform({ kind: 'worktree', inst: 'main:w', attempt: 1 });
    if (w.kind !== 'worktree') throw new Error('expected a worktree');
    strays(w.dir, 'tests/w');
    const again = ws.perform({ kind: 'worktree', inst: 'main:w', attempt: 1 });
    await expect(again).rejects.toBeInstanceOf(CheckoutOffBranch);
    await expect(again).rejects.toMatchObject({ offBranch: { expected: w.branch, on: 'tests/w', commits: 1 } });
    await ws.perform({ kind: 'work', rebranch: { branch: w.branch } });
    expect(await ws.perform({ kind: 'worktree', inst: 'main:w', attempt: 1 })).toEqual(w);
    // where it stands, read on its own: on its branch, nothing off
    expect(await ws.standsAt(w.dir)).toEqual({ head: { commit: sh(w.dir, 'rev-parse', 'HEAD').trim(), branch: w.branch } });
    expect(await ws.standsAt(p.dir)).toBeUndefined();
    expect(await ws.standsAt(p.files)).toBeUndefined();
  });

  it('rebranch does nothing on the branch already, refuses a branch no checkout of the run is meant to be on, and never forces', async () => {
    const p = repo();
    const ws = new Workspace(p);
    expect(await offBranchOf(p.dir, 'run-1')).toBeUndefined();
    await holdBranch(p.dir, 'run-1');
    const before = sh(p.dir, 'rev-parse', 'HEAD').trim();
    expect(await ws.perform({ kind: 'work', rebranch: { branch: 'run-1' } })).toMatchObject({ kind: 'work', branch: 'run-1' });
    expect(sh(p.dir, 'rev-parse', 'HEAD').trim()).toBe(before);
    await expect(ws.perform({ kind: 'work', rebranch: { branch: 'main' } })).rejects.toThrow('No checkout of this run is meant to be on main.');
    await expect(ws.perform({ kind: 'work', rebranch: { branch: 'flowbench/r1-main-z-a1' } })).rejects.toThrow('No checkout of this run is meant to be on flowbench/r1-main-z-a1.');
    // detached: named as on no branch, and switched back
    sh(p.dir, 'checkout', '-q', '--detach');
    expect(await offBranchOf(p.dir, 'run-1')).toEqual({ expected: 'run-1', commits: 0 });
    await ws.perform({ kind: 'work', rebranch: { branch: 'run-1' } });
    expect(branchOf(p.dir)).toBe('run-1');
    // a tracked change git would carry over is refused with its name, never stashed
    sh(p.dir, 'checkout', '-q', '-b', 'tests/z');
    writeFileSync(join(p.dir, 'shared.md'), 'edited\n');
    await expect(ws.perform({ kind: 'work', rebranch: { branch: 'run-1' } })).rejects.toThrow('The checkout has uncommitted changes (shared.md). Commit or remove them on the branch it is on, then try again.');
    expect(branchOf(p.dir)).toBe('tests/z');
    expect(sh(p.dir, 'stash', 'list').trim()).toBe('');
  });
});
