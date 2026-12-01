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

  it('a gate rejected with a comment sends the run back: a fresh session, told which try it is', async () => {
    const f = make();
    await drive(f.io);
    f.answerGate('ship.approve-spec', 'reject', 'Too vague');
    expect(await drive(f.io)).toEqual({ k: 'waiting' });
    const again = f.calls.filter((c) => c.key === 'ship.spec');
    expect(again).toHaveLength(2);
    expect(again[1]).toMatchObject({ fresh: true });
    expect(again[1]!.prompt).toContain('Retry 1/3 · loop ship.r4');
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

  it('an agent that asks waits for the answer, which goes into its own session word for word', async () => {
    let asked = false;
    const f = make({
      agent: (c, x) => {
        if (c.key === 'ship.spec' && !asked) {
          asked = true;
          return { report: { word: 'ASK', rest: 'Which users?' }, text: 'REPORT spec ASK Which users?' };
        }
        return working(c, x);
      },
    });
    expect(await drive(f.io)).toEqual({ k: 'waiting' });
    expect(f.questions.get('ship.spec')).toBe('Which users?');
    f.answerAsk('ship.spec', 'Admins only');
    expect(await drive(f.io)).toEqual({ k: 'waiting' });
    const spec = f.calls.filter((c) => c.key === 'ship.spec');
    expect(spec[1]).toMatchObject({ fresh: false, say: 'Admins only' });
  });

  it('a blocked agent halts the run on its step, and the halt names the instance for Retry', async () => {
    const f = make({ agent: (c, x) => (c.key === 'build.implement.2' ? { report: { word: 'BLOCKED', rest: 'no access to the API' }, text: '' } : working(c, x)) });
    await drive(f.io);
    f.answerGate('ship.approve-spec', 'approve');
    expect(await drive(f.io)).toEqual({ k: 'halted' });
    expect(f.state.halted).toMatchObject({ key: 'build.implement', reason: 'no access to the API' });
    expect(f.halts.at(-1)).toMatchObject({ key: 'build.implement', inst: 'build.implement.2' });
  });

  it('an agent that ends without its REPORT line is nudged once, then the run halts', async () => {
    const f = make({ agent: () => ({ text: 'I think I am finished.' }) });
    expect(await drive(f.io)).toEqual({ k: 'halted' });
    const spec = f.calls.filter((c) => c.key === 'ship.spec');
    expect(spec.map((c) => c.say)).toEqual([undefined, 'End with your REPORT line.']);
    expect(f.state.halted?.reason).toMatch(/ended without its REPORT line/);
  });

  it('a merge conflict sends that item back to its owner, in a new worktree', async () => {
    let conflicts = 1;
    const f = make({ integrate: (b) => (conflicts-- > 0 ? b[1] : undefined) });
    await drive(f.io);
    f.answerGate('ship.approve-spec', 'approve');
    expect(await drive(f.io)).toEqual({ k: 'waiting' });
    const second = f.calls.filter((c) => c.key === 'build.implement.2');
    expect(second).toHaveLength(2);
    expect(second[1]!.prompt).toContain('Retry 1/2 · loop build.implement.merge');
    expect(f.calls.filter((c) => c.key === 'build.implement.1')).toHaveLength(1);
    expect(f.state.steps['build.implement']).toBe('done');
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
