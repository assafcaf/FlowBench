/** The engine with its real workers on a real git repo; only the agent is a fake runner that writes files. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Run } from '@flowbench/engine';
import { describe, expect, it } from 'vitest';
import { SqliteLogStore, nodeWorkers, type RunPlace, type TurnRunner } from '../src/index.js';
import { agent, checkStep, plan, present, repo, runWith, sh } from './support.js';

/** The machine's bash, as the engine process would pass it (CI on Windows sets Git Bash here). */
export const BASH = process.env['FLOWBENCH_BASH'] ?? 'bash';

const workers = (place: RunPlace, runner: TurnRunner) => nodeWorkers({ place, runner, bash: BASH });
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
        const n = present(/Item (\d+)/.exec(c.text)?.[1], 'the item number in the brief');
        mkdirSync(join(c.cwd, 'notes'), { recursive: true });
        writeFileSync(join(c.cwd, 'notes', `${n}.md`), `note ${n}\n`);
      }
      return Promise.resolve({ stopReason: 'end_turn', last: 'Done.', session: `s-${c.inst}` });
    };
    const p = plan(
      [
        agent('plan', { brief: { text: 'Plan.', outputs: ['.work/runs/{run}/tasks.md'], checks: [], params: [] } }),
        agent('write', { worktree: true, commit: true, items: { list: '.work/runs/{run}/tasks.md', max: 2, first: false }, brief: { text: 'Write a note.', outputs: ['notes/{item}.md'], checks: [], params: [] } }),
        checkStep('chk', ['3']),
      ],
      [['plan'], ['write'], ['chk']],
    );
    const log = new SqliteLogStore(join(dir, '.work', 'engine', 'engine.db'));
    const run = runWith('r1', { log, workers: workers(place, runner) });
    await run.open();
    await run.start({ plan: p, versionHash: 'h', workflow: 'main', inputs: {} });
    await run.settled();
    expect(halted(run).map((i) => i.halt?.why)).toEqual([]);
    const ended = present(run.state.ended, 'the run to end');
    expect(ended.result).toBe('success');
    // the notes were merged into the run branch, one commit each plus merges
    expect(readFileSync(join(dir, 'notes', '2.md'), 'utf8')).toBe('note 2\n');
    expect(sh(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('run-1');
    expect(ended.notice).toMatch(/Its work is on the branch run-1/);
    // the database is the run: folding it again gives the same end
    const again = runWith('r1', { log, workers: workers(place, runner) });
    await again.open();
    expect(again.state.ended).toEqual(ended);
    log.close();
  });

  it('a conflict halts and names the file; Retry redoes the work on the run branch as it is now', async () => {
    const place = { ...repo(), runId: 'r2' };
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
    const p = plan([agent('w', { worktree: true, items: { list: '.work/runs/{run}/l.md', max: 2, first: false }, brief: { text: 'Edit.', outputs: ['shared.md'], checks: [], params: [] } })], [['w']]);
    const run = runWith('r2', { log: new SqliteLogStore(':memory:'), workers: workers(place, runner) });
    await run.open();
    await run.start({ plan: p, versionHash: 'h', workflow: 'main', inputs: {} });
    await run.settled();
    const h = present(run.state.insts.get('main:w')?.halt, 'the step to halt');
    expect(h.why).toMatch(/conflicts with work merged since it began in shared\.md/);
    expect(sh(dir, 'status', '--porcelain', '--untracked-files=no').trim()).toBe('');
    await run.retry({ inst: 'main:w' });
    await run.settled();
    // redone from the run branch as it is now: it merges cleanly
    expect(run.state.ended?.result).toBe('success');
  });

  it('a script that fails its check gives its output; an edited script is refused as the platform failure', async () => {
    const place = { ...repo(), runId: 'r3' };
    const { dir } = place;
    const run = runWith('r3', { log: new SqliteLogStore(':memory:'), workers: workers(place, idle) });
    await run.open();
    await run.start({ plan: plan([checkStep('chk', ['5'])], [['chk']]), versionHash: 'h', workflow: 'main', inputs: {} });
    await run.settled();
    expect(run.state.insts.get('main:chk')?.halt?.why).toBe('only 0 notes');
    // an edited script is no longer the dressed harness's
    writeFileSync(join(dir, '.flowbench', 'scripts', 'check-notes.sh'), 'exit 0\n');
    await run.retry({ inst: 'main:chk' });
    await run.settled();
    expect(run.state.insts.get('main:chk')?.halt?.why).toMatch(/differs from the dressed harness/);
  });
});
