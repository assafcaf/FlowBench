/** The engine with its real workers on a real git repo; only the agent is a fake runner that writes files. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PlanAgent, PlanStep, RunPlan } from '@flowbench/core';
import { Run } from '@flowbench/engine';
import { describe, expect, it } from 'vitest';
import { FileLogStore, nodeWorkers, type TurnRunner } from '../src/index.js';

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });

/** A repo dressed with one script, `check-notes`, that passes when notes/ holds at least `$1` files. */
function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'fb-engine-'));
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, 'config', 'user.email', 't@t');
  sh(dir, 'config', 'user.name', 't');
  const body = 'set -e\nn="$(ls notes 2>/dev/null | wc -l)"\n[ "$n" -ge "${1:-1}" ] || { echo "only $n notes"; exit 1; }\necho ok\n';
  mkdirSync(join(dir, '.flowbench', 'scripts'), { recursive: true });
  writeFileSync(join(dir, '.flowbench', 'scripts', 'check-notes.sh'), body);
  writeFileSync(join(dir, '.flowbench', 'manifest.json'), JSON.stringify({ scripts: [{ name: 'check-notes', file: '.flowbench/scripts/check-notes.sh' }] }));
  writeFileSync(join(dir, '.flowbench', 'lock.json'), JSON.stringify({ files: [{ path: '.flowbench/scripts/check-notes.sh', sha256: createHash('sha256').update(body).digest('hex') }] }));
  writeFileSync(join(dir, '.gitignore'), '.work/\n');
  writeFileSync(join(dir, 'shared.md'), 'base\n');
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-qm', 'base');
  sh(dir, 'checkout', '-qb', 'run-1');
  return dir;
}

const agent = (id: string, extra: Partial<PlanAgent> = {}): PlanAgent => ({
  id,
  key: `main.${id}`,
  name: id,
  kind: 'agent',
  agent: `a-${id}`,
  me: id,
  canAsk: false,
  worktree: false,
  commit: false,
  brief: { text: `Do ${id}.`, outputs: [], checks: [], params: [] },
  talksTo: [],
  ...extra,
});

function plan(steps: PlanStep[], stages: string[][]): RunPlan {
  const all: Record<string, PlanStep> = { start: { id: 'start', key: 'main.start', name: 'Start', kind: 'trigger' }, end: { id: 'end', key: 'main.end', name: 'End', kind: 'end', result: 'success' } };
  for (const s of steps) all[s.id] = s;
  return { format: 'flowbench.runplan/v1', workflows: { main: { id: 'main', name: 'Main', stages: [['start'], ...stages, ['end']], steps: all, isRoot: true } }, entries: [] };
}

async function until(run: Run, done: () => boolean, ms = 20_000) {
  const t = Date.now();
  while (!done()) {
    if (Date.now() - t > ms) throw new Error(`Timed out:\n${run.events.slice(-12).map((e) => JSON.stringify(e).slice(0, 200)).join('\n')}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe('engine with its node workers', () => {
  it('plans, writes per item in worktrees, integrates, checks with a real script, gathers nothing amiss, and ends on what git holds', async () => {
    const dir = repo();
    // the fake agent: a planner writes the list; each writer writes its own note in its worktree
    const runner: TurnRunner = async (c) => {
      c.ctx.progress({ kind: 'text', text: `working in ${c.cwd}` });
      if (c.agent === 'a-plan') {
        mkdirSync(join(dir, '.work', 'runs', 'r1'), { recursive: true });
        writeFileSync(join(dir, '.work', 'runs', 'r1', 'tasks.md'), '- one\n- two\n- three\n');
      } else {
        const n = /Item (\d+)/.exec(c.text)![1];
        mkdirSync(join(c.cwd, 'notes'), { recursive: true });
        writeFileSync(join(c.cwd, 'notes', `${n}.md`), `note ${n}\n`);
      }
      return { stopReason: 'end_turn', last: 'Done.', session: `s-${c.inst}` };
    };
    const p = plan(
      [
        agent('plan', { brief: { text: 'Plan.', outputs: ['.work/runs/{run}/tasks.md'], checks: [], params: [] } }),
        agent('write', { worktree: true, commit: true, items: { list: '.work/runs/{run}/tasks.md', max: 2, first: false }, brief: { text: 'Write a note.', outputs: ['notes/{item}.md'], checks: [], params: [] } }),
        { id: 'chk', key: 'main.chk', name: 'Notes there?', kind: 'check', script: 'check-notes', args: ['3'], tries: [], pass: { go: { skip: [] } }, fail: { halt: true } },
      ],
      [['plan'], ['write'], ['chk']],
    );
    const log = new FileLogStore(join(dir, '.work', 'engine'));
    const run = new Run('r1', { log, workers: nodeWorkers({ runId: 'r1', folder: dir, checkout: dir }, runner) });
    await run.open();
    await run.start({ plan: p, versionHash: 'h', workflow: 'main' });
    await until(run, () => !!run.state.ended || [...run.state.insts.values()].some((i) => i.status === 'halted'));
    expect([...run.state.insts.values()].filter((i) => i.status === 'halted').map((i) => i.halt?.why)).toEqual([]);
    expect(run.state.ended?.result).toBe('success');
    // the notes were merged into the run branch, one commit each plus merges
    expect(readFileSync(join(dir, 'notes', '2.md'), 'utf8')).toBe('note 2\n');
    expect(sh(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('run-1');
    expect(run.state.ended?.notice).toMatch(/Its work is on the branch run-1/);
    // the log on disk is the run: folding it again gives the same end
    const again = new Run('r1', { log, workers: nodeWorkers({ runId: 'r1', folder: dir, checkout: dir }, runner) });
    await again.open();
    expect(again.state.ended).toEqual(run.state.ended);
    expect(existsSync(join(dir, '.work', 'engine', 'r1.jsonl'))).toBe(true);
  }, 30_000);

  it('a conflict halts and names the file; Retry redoes the work on the run branch as it is now', async () => {
    const dir = repo();
    let tries = 0;
    const runner: TurnRunner = async (c) => {
      tries++;
      // both items rewrite the same line: the second merge conflicts on its first try
      writeFileSync(join(c.cwd, 'shared.md'), `${c.item}\n`);
      return { stopReason: 'end_turn', last: 'Done.', session: `s-${tries}` };
    };
    mkdirSync(join(dir, '.work', 'runs', 'r2'), { recursive: true });
    writeFileSync(join(dir, '.work', 'runs', 'r2', 'l.md'), '- a\n- b\n');
    const p = plan([agent('w', { worktree: true, items: { list: '.work/runs/{run}/l.md', max: 2, first: false }, brief: { text: 'Edit.', outputs: ['shared.md'], checks: [], params: [] } })], [['w']]);
    const run = new Run('r2', { log: new FileLogStore(join(dir, '.work', 'engine')), workers: nodeWorkers({ runId: 'r2', folder: dir, checkout: dir }, runner) });
    await run.open();
    await run.start({ plan: p, versionHash: 'h', workflow: 'main' });
    await until(run, () => run.state.insts.get('main:w')?.status === 'halted');
    const h = run.state.insts.get('main:w')!.halt!;
    expect(h.why).toMatch(/conflicts with work merged since it began in shared\.md/);
    expect(sh(dir, 'status', '--porcelain', '--untracked-files=no').trim()).toBe('');
    await run.retry({ inst: 'main:w' });
    await until(run, () => !!run.state.ended || run.state.insts.get('main:w')?.status === 'halted');
    // redone from the run branch as it is now: it merges cleanly
    expect(run.state.ended?.result).toBe('success');
  }, 30_000);

  it('a script that fails its check gives its output; one that cannot start is the platform failure', async () => {
    const dir = repo();
    const p = plan([{ id: 'chk', key: 'main.chk', name: 'Notes there?', kind: 'check', script: 'check-notes', args: ['5'], tries: [], pass: { go: { skip: [] } }, fail: { halt: true } }], [['chk']]);
    const run = new Run('r3', { log: new FileLogStore(join(dir, '.work', 'engine')), workers: nodeWorkers({ runId: 'r3', folder: dir, checkout: dir }, async () => ({ stopReason: 'end_turn', last: '' })) });
    await run.open();
    await run.start({ plan: p, versionHash: 'h', workflow: 'main' });
    await until(run, () => run.state.insts.get('main:chk')?.status === 'halted');
    expect(run.state.insts.get('main:chk')!.halt!.why).toBe('only 0 notes');
    // an edited script is refused: it is no longer the dressed harness's
    writeFileSync(join(dir, '.flowbench', 'scripts', 'check-notes.sh'), 'exit 0\n');
    await run.retry({ inst: 'main:chk' });
    await until(run, () => run.state.insts.get('main:chk')?.status === 'halted' && run.state.insts.get('main:chk')!.halt!.why !== 'only 0 notes');
    expect(run.state.insts.get('main:chk')!.halt!.why).toMatch(/differs from the dressed harness/);
  }, 30_000);
});
