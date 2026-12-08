/** The engine with its real workers on a real git repo; only the agent is a fake runner that writes files. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EffectInput } from '@flowbench/contracts';
import type { Run } from '@flowbench/engine';
import { describe, expect, it, vi } from 'vitest';
import { SqliteLogStore, nodeWorkers, type RunPlace, type TurnRunner } from '../src/index.js';
import { TOOLS, agent, checkStep, pinOf, plan, present, repo, runWith, sh } from './support.js';

const workers = (place: RunPlace, runner: TurnRunner) => nodeWorkers({ place, runner, tools: TOOLS });
const halted = (run: Run) => [...run.state.insts.values()].filter((i) => i.status === 'halted');
const idle: TurnRunner = () => Promise.resolve({ stopReason: 'end_turn', last: '' });

describe('engine with its node workers', () => {
  it('plans, writes per item in worktrees, integrates, checks with a real script, and ends on what git holds', async () => {
    const place = repo();
    const { dir } = place;
    // the fake agent: a planner writes the list; each writer writes its own note in its worktree
    const runner: TurnRunner = (c) => {
      c.ctx.progress({ kind: 'text', text: `working in ${c.cwd}` });
      if (c.agent === 'a-plan') {
        mkdirSync(join(dir, '.work', 'runs', 'r1'), { recursive: true });
        writeFileSync(join(dir, '.work', 'runs', 'r1', 'tasks.md'), '- one\n- two\n- three\n');
      } else {
        const n = present(/#(\d+)$/.exec(c.inst)?.[1], 'the item number of the instance');
        mkdirSync(join(c.cwd, 'notes'), { recursive: true });
        writeFileSync(join(c.cwd, 'notes', `${n}.md`), `note ${n}\n`);
      }
      return Promise.resolve({ stopReason: 'end_turn', last: 'Done.', session: `s-${c.inst}` });
    };
    const p = plan(
      [
        agent('plan', { brief: { text: 'Plan.', outputs: ['.work/runs/{run}/tasks.md'], checks: [], params: [] } }),
        agent('write', { worktree: true, commit: true, items: { list: '.work/runs/{run}/tasks.md', max: 2, first: false }, brief: { text: 'Write a note on {line}.', outputs: ['notes/{item}.md'], checks: [], params: [] } }),
        checkStep('chk', ['3']),
      ],
      [['plan'], ['write'], ['chk']],
    );
    const log = new SqliteLogStore(join(dir, '.work', 'engine', 'engine.db'));
    const run = runWith('r1', { log, workers: workers(place, runner) });
    await run.open();
    await run.start({ plan: p, ...pinOf(place), versionHash: 'h', workflow: 'main', inputs: {} });
    await run.settled();
    expect(halted(run).map((i) => i.halt?.why)).toEqual([]);
    const ended = present(run.state.ended, 'the run to end');
    expect(ended.result).toBe('success');
    // the notes were merged into the run branch, one commit each plus merges
    expect(readFileSync(join(dir, 'notes', '2.md'), 'utf8')).toBe('note 2\n');
    expect(sh(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('run-1');
    expect(ended.notice).toMatch(/Its work is on the branch run-1/);
    // ADR-0059 amendment 1: where the checkout stood as steps ended and as the run ended, as git says
    const head = { commit: sh(dir, 'rev-parse', 'HEAD').trim(), branch: 'run-1' };
    const ends = run.events.filter((e) => e.type === 'InstanceDone');
    expect(ends.find((e) => e.inst === 'main:plan')?.head).toMatchObject({ branch: 'run-1' });
    expect(ends.find((e) => e.inst === 'main:chk')?.head).toEqual(head);
    expect(run.events.find((e) => e.type === 'RunEnded')).toMatchObject({ head });
    // the database is the run: folding it again gives the same end
    const again = runWith('r1', { log, workers: workers(place, runner) });
    await again.open();
    expect(again.state.ended).toEqual(ended);
    log.close();
  });

  it("a run branch the person's repository refuses halts the step with git's reason, never a silent skip (ADR-0048)", async () => {
    const place = repo();
    const runner: TurnRunner = (c) => {
      writeFileSync(join(c.cwd, 'note.md'), 'a note\n');
      return Promise.resolve({ stopReason: 'end_turn', last: 'Done.', session: 's-1' });
    };
    const mirror = () => Promise.reject(new Error('git push: ! [remote rejected] flowbench/run-1 (hook declined)'));
    const p = plan([agent('w', { commit: true, brief: { text: 'Write a note.', outputs: ['note.md'], checks: [], params: [] } })], [['w']]);
    const run = runWith('r3', { log: new SqliteLogStore(':memory:'), workers: nodeWorkers({ place, runner, tools: TOOLS, mirror }) });
    await run.open();
    await run.start({ plan: p, ...pinOf(place), versionHash: 'h', workflow: 'main', inputs: {} });
    await run.settled();
    expect(halted(run).map((i) => i.halt?.why)).toEqual([expect.stringContaining('hook declined')]);
    expect(run.state.ended).toBeUndefined();
  });

  it('a conflict halts and names the file; Retry redoes the work on the run branch as it is now', async () => {
    const base = repo();
    const place = { ...base, runId: 'r2', files: join(base.dir, '.work', 'runs', 'r2'), worktrees: join(base.dir, '.work', 'wt', 'r2') };
    const { dir } = place;
    let tries = 0;
    const runner: TurnRunner = (c) => {
      tries++;
      // both items rewrite the same line: the second merge conflicts on its first try
      writeFileSync(join(c.cwd, 'shared.md'), `${c.item ?? ''}\n`);
      return Promise.resolve({ stopReason: 'end_turn', last: 'Done.', session: `s-${String(tries)}` });
    };
    mkdirSync(join(dir, '.work', 'runs', 'r2'), { recursive: true });
    writeFileSync(join(dir, '.work', 'runs', 'r2', 'l.md'), '- a\n- b\n');
    const p = plan([agent('w', { worktree: true, items: { list: '.work/runs/{run}/l.md', max: 2, first: false }, brief: { text: 'Edit for {line}.', outputs: ['shared.md'], checks: [], params: [] } })], [['w']]);
    const run = runWith('r2', { log: new SqliteLogStore(':memory:'), workers: workers(place, runner) });
    await run.open();
    await run.start({ plan: p, ...pinOf(place), versionHash: 'h', workflow: 'main', inputs: {} });
    await run.settled();
    const h = present(run.state.insts.get('main:w')?.halt, 'the step to halt');
    expect(h.why).toMatch(/conflicts with work merged since it began in shared\.md/);
    expect(sh(dir, 'status', '--porcelain', '--untracked-files=no').trim()).toBe('');
    expect(h.kind).toBe('conflict');
    await run.resumeHalt({ halt: h.id, action: 'retry' });
    await run.settled();
    // redone from the run branch as it is now: it merges cleanly
    expect(run.state.ended?.result).toBe('success');
  });

  it('a script that fails its check gives its output; an edited script is refused as the platform failure', async () => {
    const place = { ...repo(), runId: 'r3' };
    const { dir } = place;
    const run = runWith('r3', { log: new SqliteLogStore(':memory:'), workers: workers(place, idle) });
    await run.open();
    await run.start({ plan: plan([checkStep('chk', ['5'])], [['chk']]), ...pinOf(place), versionHash: 'h', workflow: 'main', inputs: {} });
    await run.settled();
    const halt = present(run.state.insts.get('main:chk')?.halt, 'the check to halt');
    expect(halt.why).toBe('only 0 notes');
    // an edited script is no longer the dressed harness's
    writeFileSync(join(dir, '.flowbench', 'scripts', 'check-notes.sh'), 'exit 0\n');
    await run.resumeHalt({ halt: halt.id, action: 'retry' });
    await run.settled();
    expect(run.state.insts.get('main:chk')?.halt?.why).toMatch(/differs from the dressed harness/);
  });
});

describe('the place a run is pinned to', () => {
  it('is the only place these workers serve: a run that began elsewhere is refused before any work', async () => {
    const place = repo();
    const ran: string[] = [];
    const w = workers(place, (c) => {
      ran.push(c.inst);
      return Promise.resolve({ stopReason: 'end_turn', last: '' });
    });
    const ctx = { runId: 'r1', id: 'e1', signal: new AbortController().signal, progress: () => undefined, permission: () => Promise.resolve(undefined), onMessage: () => undefined };
    const elsewhere = { harness: pinOf(place).harness, place: { ...pinOf(place).place, base: 'b'.repeat(40) } };
    await expect(w.perform({ kind: 'turn', inst: 'main:a', agent: 'a', step: 'a', fresh: true, prompt: 'x', outputs: [] }, { ...ctx, pinned: elsewhere })).rejects.toThrow(
      `This run began from ${'b'.repeat(40)}, and the workers here were given a checkout that began from ${place.base}.`,
    );
    expect(ran).toEqual([]);
  });
});

describe('a note to an agent at work (ADR-0019)', () => {
  it("goes into the live session of the receiver's turn, as written; or says why it could not", async () => {
    const place = repo();
    const heard: string[] = [];
    let take = true;
    let finish: () => void = () => undefined;
    const w = workers(place, (c) => {
      c.ctx.onMessage((text) => {
        heard.push(text);
        return take;
      });
      return new Promise((r) => {
        finish = () => {
          r({ stopReason: 'end_turn', last: 'Done.' });
        };
      });
    });
    const steering: Array<(t: string) => boolean> = [];
    let steered: () => void = () => undefined;
    const live = new Promise<void>((r) => {
      steered = r;
    });
    const onMessage = (t: (x: string) => boolean): void => {
      steering.push(t);
      steered();
    };
    const ctx = { runId: 'r1', id: 'e1', signal: new AbortController().signal, progress: () => undefined, permission: () => Promise.resolve(undefined), onMessage, pinned: pinOf(place) };
    const note = { kind: 'deliver' as const, inst: 'main:a', to: 'main:b', file: '.work/runs/r1/a-to-b.md' };
    expect(await w.perform(note, ctx)).toEqual({ kind: 'deliver', delivered: false, why: 'The note .work/runs/r1/a-to-b.md is not there.' });
    mkdirSync(join(place.dir, '.work', 'runs', 'r1'), { recursive: true });
    writeFileSync(join(place.dir, '.work', 'runs', 'r1', 'a-to-b.md'), 'Use the second file.\n');
    expect(await w.perform(note, ctx)).toEqual({ kind: 'deliver', delivered: false, why: 'main:b is not taking words now.' });
    const turn = w.perform({ kind: 'turn', inst: 'main:b', agent: 'b', step: 'b', fresh: true, prompt: 'Do b.', outputs: [] }, ctx);
    // the session is live once the turn has started (after the workspace links the run's files into its worktrees)
    await live;
    expect(await w.perform(note, ctx)).toEqual({ kind: 'deliver', delivered: true });
    expect(heard).toEqual(['Use the second file.\n']);
    // the engine's own steering hook was given the same session
    expect(steering).toHaveLength(1);
    take = false;
    expect(await w.perform(note, ctx)).toEqual({ kind: 'deliver', delivered: false, why: "main:b's turn ended as the note arrived." });
    finish();
    await turn;
    expect(await w.perform(note, ctx)).toEqual({ kind: 'deliver', delivered: false, why: 'main:b is not taking words now.' });
  });
});

describe('a worker told to stop does nothing more in the checkout (FLOW-135)', () => {
  const ctxOf = (place: RunPlace, signal: AbortSignal) => ({ runId: 'r1', id: 'e1', signal, progress: () => undefined, permission: () => Promise.resolve(undefined), onMessage: () => undefined, pinned: pinOf(place) });

  it('a turn stopped as it ends reads nothing more of git: no run files, no branch, no head', async () => {
    const place = repo();
    let ran = false;
    const w = workers(place, () => {
      ran = true;
      return Promise.resolve({ stopReason: 'end_turn', last: 'Done.' });
    });
    const ws = w.workspace;
    const stop = new AbortController();
    // the Stop lands after the turn's own last step (the run's files linked into its worktrees)
    const link = ws.linkWorktrees.bind(ws);
    vi.spyOn(ws, 'linkWorktrees').mockImplementation(async (s) => {
      await link(s);
      if (ran) stop.abort();
    });
    const runFiles = vi.spyOn(ws, 'runFiles');
    const offBranch = vi.spyOn(ws, 'offBranch');
    const head = vi.spyOn(ws, 'head');
    await expect(w.perform({ kind: 'turn', inst: 'main:a', agent: 'a', step: 'a', fresh: true, prompt: 'Do a.', outputs: [] }, ctxOf(place, stop.signal))).rejects.toThrow(/^Stopped\.$/u);
    expect(stop.signal.aborted).toBe(true);
    expect(runFiles).not.toHaveBeenCalled();
    expect(offBranch).not.toHaveBeenCalled();
    expect(head).not.toHaveBeenCalled();
  });

  it('a turn in its worktree stopped once the run checkout is read reads nothing of the worktree, nor the head (FLOW-133)', async () => {
    const place = repo();
    const w = workers(place, idle);
    const ws = w.workspace;
    const wt = await ws.perform({ kind: 'worktree', inst: 'main:a', attempt: 1 });
    if (wt.kind !== 'worktree') throw new Error('expected a worktree');
    const stop = new AbortController();
    const read = ws.offBranch.bind(ws);
    vi.spyOn(ws, 'offBranch').mockImplementation(async () => {
      const r = await read();
      stop.abort();
      return r;
    });
    const standsAt = vi.spyOn(ws, 'standsAt');
    const head = vi.spyOn(ws, 'head');
    await expect(w.perform({ kind: 'turn', inst: 'main:a', agent: 'a', step: 'a', fresh: true, prompt: 'Do a.', outputs: [], cwd: wt.dir }, ctxOf(place, stop.signal))).rejects.toThrow(/^Stopped\.$/u);
    expect(standsAt).not.toHaveBeenCalled();
    expect(head).not.toHaveBeenCalled();
  });

  it("a check in its step's worktree stopped as its worktree is read, or before, reads no head (FLOW-133)", async () => {
    const place = repo();
    const w = workers(place, idle);
    const ws = w.workspace;
    const wt = await ws.perform({ kind: 'worktree', inst: 'main:a', attempt: 1 });
    if (wt.kind !== 'worktree') throw new Error('expected a worktree');
    const check: EffectInput = { kind: 'check', inst: 'main:a', name: 'notes', script: 'check-notes', args: ['0'], cwd: wt.dir };
    const head = vi.spyOn(ws, 'head');
    // stopped while its worktree is read: the reading is let go, and nothing more is read
    const late = new AbortController();
    const stands = ws.standsAt.bind(ws);
    const standsAt = vi.spyOn(ws, 'standsAt').mockImplementation(async (d) => {
      const r = await stands(d);
      late.abort();
      return r;
    });
    await expect(w.perform(check, ctxOf(place, late.signal))).rejects.toThrow(/^Stopped\.$/u);
    expect(standsAt).toHaveBeenCalledTimes(1);
    expect(head).not.toHaveBeenCalled();
    // stopped as the run checkout is read: its worktree is not read at all
    const early = new AbortController();
    const read = ws.offBranch.bind(ws);
    vi.spyOn(ws, 'offBranch').mockImplementation(async () => {
      const r = await read();
      early.abort();
      return r;
    });
    await expect(w.perform(check, ctxOf(place, early.signal))).rejects.toThrow(/^Stopped\.$/u);
    expect(standsAt).toHaveBeenCalledTimes(1);
    expect(head).not.toHaveBeenCalled();
  });

  it('a commit stopped as it ends is not mirrored; asked again at Resume with nothing new, it mirrors the branch head', async () => {
    const place = repo();
    const pushes: string[] = [];
    const w = nodeWorkers({ place, runner: idle, tools: TOOLS, mirror: () => Promise.resolve(void pushes.push(sh(place.dir, 'rev-parse', 'HEAD').trim())) });
    const ws = w.workspace;
    writeFileSync(join(place.dir, 'a.md'), 'a\n');
    const stop = new AbortController();
    const perform = ws.perform.bind(ws);
    const moved = vi.spyOn(ws, 'perform').mockImplementation(async (e, s) => {
      const r = await perform(e, s);
      stop.abort();
      return r;
    });
    const head = vi.spyOn(ws, 'head');
    await expect(w.perform({ kind: 'commit', message: 'a' }, ctxOf(place, stop.signal))).rejects.toThrow(/^Stopped\.$/u);
    expect(pushes).toEqual([]);
    expect(head).not.toHaveBeenCalled();
    moved.mockRestore();
    // Resume asks for the commit again: nothing new to commit, and the mirror still shows the branch as it is
    const again = await w.perform({ kind: 'commit', message: 'a' }, ctxOf(place, new AbortController().signal));
    const now = sh(place.dir, 'rev-parse', 'HEAD').trim();
    expect(pushes).toEqual([now]);
    expect(again).toMatchObject({ kind: 'commit', head: { commit: now } });
  });
});
