/**
 * The engine's walk (drive.ts) against an in-memory fb.sh (fakeDrive.ts), on the golden run plan
 * (fixtures/pad-like/runplan.json): gates and their loops, a nested workflow, items in parallel
 * worktrees and their merge, a check that sends the run back, questions, halts and resume.
 * Fast and deterministic: no bash, no git, no agent process.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RunPlan } from '@flowbench/core';
import { describe, expect, it } from 'vitest';
import { drive, type AgentCall } from '../src/runs/drive.js';
import { done, fakeDrive, RUN, type FakeDrive, type FakeOptions } from './fakeDrive.js';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const PLAN = JSON.parse(readFileSync(join(ROOT, 'fixtures/pad-like/runplan.json'), 'utf8')) as RunPlan;
const TASKS = `.work/runs/${RUN}/tasks.md`;

/** Agents that do their job: the planner writes three tasks; everyone reports DONE. */
const working = (c: AgentCall, f: FakeDrive) => {
  if (c.agent === 'planner') f.files.set(TASKS, '# Tasks\n- T1: one\n- T2: two\n- T3: three\n');
  return done();
};
const make = (o: FakeOptions = {}) => fakeDrive(PLAN, 'ship', { agent: working, ...o });
const agentsCalled = (f: FakeDrive) => f.calls.map((c) => c.key);

describe('engine walk (in-memory fb.sh)', () => {
  it('walks the whole plan: each stop at a gate waits for the person, then carries on to the End', async () => {
    const f = make();
    expect(await drive(f.io)).toEqual({ k: 'waiting' });
    expect(agentsCalled(f)).toEqual(['ship.spec']);
    f.answerGate('ship.approve-spec', 'approve');

    expect(await drive(f.io)).toEqual({ k: 'waiting' });
    // plan, then the nested build: tests, three owners side by side in their worktrees, merged
    expect(agentsCalled(f)).toEqual(['ship.spec', 'ship.plan', 'build.write-tests', 'build.implement.1', 'build.implement.2', 'build.implement.3']);
    expect(f.calls.filter((c) => c.key.startsWith('build.implement.')).map((c) => c.cwd)).toEqual(['/wt/build.implement.1', '/wt/build.implement.2', '/wt/build.implement.3']);
    expect(f.fbCalls.find((c) => c.args[0] === 'integrate')!.args.slice(2)).toEqual(['fb/build.implement.1', 'fb/build.implement.2', 'fb/build.implement.3']);
    // the check ran under its own 900 s limit, not the bookkeeping one
    expect(f.fbCalls.find((c) => c.args[0] === 'check')!.opts?.timeoutMs).toBeGreaterThan(900_000);
    expect(f.state.steps).toMatchObject({ 'ship.build': 'done', 'build.implement': 'done', 'build.run-tests': 'done', 'ship.summarize': 'done' });

    f.answerGate('ship.approve-change', 'approve');
    expect(await drive(f.io)).toEqual({ k: 'end', result: 'success' });
    expect(f.state.steps['ship.done']).toBe('done');
    expect(f.notices.at(-1)).toMatch(/the run is finished \(success\)/);
  });

  it('an agent is sent the workflow\'s words only: its brief, never the engine\'s protocol', async () => {
    const f = make();
    await drive(f.io);
    f.answerGate('ship.approve-spec', 'approve');
    await drive(f.io);
    expect(f.calls.length).toBeGreaterThan(3);
    for (const c of f.calls) {
      expect(c.prompt).not.toMatch(/REPORT|fb\.sh|FlowBench|Job:|\bRun r1\b|state key/);
      expect(c.say).toBeUndefined();
    }
    const spec = f.calls[0]!.prompt;
    expect(spec).toMatch(/^Write the spec for the request\./);
    expect(spec).toContain(`.work/runs/${RUN}/spec.md`);
    expect(f.calls.find((c) => c.key === 'build.implement.2')!.prompt).toMatch(/Item 2: - T2: two$/);
    // a value that differs per repository is filled in, never looked up by the agent
    expect(f.calls.find((c) => c.key === 'build.implement.2')!.prompt).toContain('Run the tests (`<test_command>`)');
    // the checks that prove the outputs ran in the engine, per instance
    const lint = f.fbCalls.find((c) => c.args[0] === 'script' && c.args[2] === 'ship.spec.spec-lint')!;
    // where the check runs (the run's worktree) has no run folder: it gets the file where it is
    expect(lint.args.slice(3)).toEqual(['spec-lint', `/repo/.work/runs/${RUN}/spec.md`]);
    expect(lint.opts?.cwd).toBeUndefined();
    // an item in its own worktree: its checks run there, where its files are
    const rule = f.fbCalls.find((c) => c.args[0] === 'script' && c.args[2] === 'build.implement.2.no-main-push')!;
    expect(rule.opts?.cwd).toBe('/wt/build.implement.2');
    expect(f.settled.get('ship.spec')).toEqual({ state: 'done', result: 'Done.' });
  });

  it('a gate rejected with a comment sends the run back: a fresh session with the reviewer\'s words as written', async () => {
    const f = make();
    await drive(f.io);
    f.answerGate('ship.approve-spec', 'reject', 'Too vague');
    expect(await drive(f.io)).toEqual({ k: 'waiting' });
    const again = f.calls.filter((c) => c.key === 'ship.spec');
    expect(again).toHaveLength(2);
    expect(again[1]).toMatchObject({ fresh: true });
    expect(again[1]!.prompt).toMatch(/\n\nToo vague$/);
    expect(again[1]!.prompt).not.toMatch(/Retry|loop/);
    const attempt = f.fbCalls.find((c) => c.args[0] === 'attempt')!.args;
    expect(attempt).toEqual(['attempt', RUN, 'ship.r4', '3', '--feedback', 'Too vague', 'ship.spec', 'ship.approve-spec']);
  });

  it('a failing check sends the owners back; out of tries, the run halts on the check', async () => {
    let runs = 0;
    const f = make({ script: (args) => (args[0] === 'check' ? (runs++, false) : true) });
    await drive(f.io);
    f.answerGate('ship.approve-spec', 'approve');
    expect(await drive(f.io)).toEqual({ k: 'halted' });
    // the first run, then three tries
    expect(runs).toBe(4);
    expect(f.calls.filter((c) => c.key === 'build.implement.1')).toHaveLength(4);
    expect(f.state.halted).toMatchObject({ key: 'build.run-tests', reason: 'sent back 3 times' });
    expect(f.halts.at(-1)).toMatchObject({ key: 'build.run-tests', loop: 'build.n7' });
    // each try writes its report to a new path
    const paths = f.fbCalls.filter((c) => c.args[0] === 'check').map((c) => c.args.at(-1));
    expect(new Set(paths).size).toBe(4);
  });

  it('an agent that ends with a question and no outputs waits for the answer, which goes into its own session word for word', async () => {
    let asked = false;
    const q = 'Who is this for?\n\n1. Admins\n2. Everyone';
    const f = make({
      agent: (c, x) => {
        if (c.key === 'ship.spec' && !asked) {
          asked = true;
          return done(q);
        }
        return working(c, x);
      },
      missing: (key, paths) => (key === 'ship.spec' && asked && f.calls.filter((c) => c.key === key).length === 1 ? paths : []),
    });
    expect(await drive(f.io)).toEqual({ k: 'waiting' });
    expect(f.questions.get('ship.spec')).toBe(q);
    f.answerAsk('ship.spec', 'Admins only');
    expect(await drive(f.io)).toEqual({ k: 'waiting' });
    const spec = f.calls.filter((c) => c.key === 'ship.spec');
    expect(spec[1]).toMatchObject({ fresh: false, say: 'Admins only' });
  });

  it('a refusal halts the run on its step, and the halt names the instance for Retry', async () => {
    const f = make({ agent: (c, x) => (c.key === 'build.implement.2' ? { text: 'I cannot do that.', stopReason: 'refusal' } : working(c, x)) });
    await drive(f.io);
    f.answerGate('ship.approve-spec', 'approve');
    expect(await drive(f.io)).toEqual({ k: 'halted' });
    expect(f.state.halted).toMatchObject({ key: 'build.implement', reason: 'owner · 2 declined to go on' });
    expect(f.halts.at(-1)).toMatchObject({ key: 'build.implement', inst: 'build.implement.2' });
    expect(f.settled.get('build.implement.2')?.state).toBe('failed');
  });

  it('a turn that ends without its outputs and without a question goes to the person, never nudged', async () => {
    const f = make({ agent: () => done('I think I am finished.'), missing: (_k, paths) => paths });
    expect(await drive(f.io)).toEqual({ k: 'waiting' });
    expect(f.calls.filter((c) => c.key === 'ship.spec')).toHaveLength(1);
    expect(f.questions.get('ship.spec')).toBe('spec-writer ended without writing spec.md.\n\nI think I am finished.');
    f.answerAsk('ship.spec', 'Write it to the path you were given.');
    await drive(f.io);
    expect(f.calls.filter((c) => c.key === 'ship.spec')[1]).toMatchObject({ fresh: false, say: 'Write it to the path you were given.' });
  });

  it('a failed output check goes back to the agent as its own output, at most twice, then halts', async () => {
    const f = make({ script: (args) => (args[2] === 'ship.spec.spec-lint' ? { code: 0, stdout: 'spec.md: behaviour 2 has no example\nSCRIPT FAILED ship.spec.spec-lint exit=1\n', stderr: '' } : true) });
    expect(await drive(f.io)).toEqual({ k: 'halted' });
    const spec = f.calls.filter((c) => c.key === 'ship.spec');
    expect(spec.map((c) => c.say)).toEqual([undefined, 'spec.md: behaviour 2 has no example', 'spec.md: behaviour 2 has no example']);
    expect(f.state.halted).toMatchObject({ key: 'ship.spec', reason: 'spec.md: behaviour 2 has no example' });
  });

  it('a merge conflict halts for the person; no agent is told how to merge', async () => {
    let conflicts = 1;
    const f = make({ integrate: (b) => (conflicts-- > 0 ? b[1] : undefined) });
    await drive(f.io);
    f.answerGate('ship.approve-spec', 'approve');
    expect(await drive(f.io)).toEqual({ k: 'halted' });
    expect(f.state.halted?.reason).toMatch(/^fb\/build\.implement\.2 conflicts with the run branch/);
    expect(f.calls.filter((c) => c.key === 'build.implement.2')).toHaveLength(1);
  });

  it('resumes from the state the run has: finished steps are not run again', async () => {
    const f = make({ state: { steps: { 'ship.spec': 'done', 'ship.approve-spec': 'done', 'ship.plan': 'done' }, gates: { 'ship.approve-spec': { decision: 'approve' } } } });
    f.files.set(TASKS, '- T1: only\n');
    expect(await drive(f.io)).toEqual({ k: 'waiting' });
    expect(agentsCalled(f)).toEqual(['build.write-tests', 'build.implement.1']);
  });

  it('Stop while an agent works ends the walk as stopped, with nothing after it', async () => {
    const f = make({
      agent: (c, x) => {
        if (c.key === 'ship.spec') {
          x.abort.abort();
          return { text: '', stopped: true };
        }
        return working(c, x);
      },
    });
    expect(await drive(f.io)).toEqual({ k: 'stopped' });
    expect(agentsCalled(f)).toEqual(['ship.spec']);
    expect(f.state.halted).toBeUndefined();
  });
});
