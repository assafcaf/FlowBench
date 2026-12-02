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
import { runPlan } from '@flowbench/core';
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

  it('the end says what the repository really holds: commits on the run branch, or nothing committed', async () => {
    const end = async (work: { commits?: number; dirty: number }) => {
      const f = make({ state: { branch: 'flowbench/r1' } as never, work });
      await drive(f.io);
      f.answerGate('ship.approve-spec', 'approve');
      await drive(f.io);
      f.answerGate('ship.approve-change', 'approve');
      await drive(f.io);
      return f.notices.at(-1)!;
    };
    expect(await end({ commits: 3, dirty: 0 })).toMatch(/Its work is on the branch flowbench\/r1 \(3 commits\)\. /);
    expect(await end({ commits: 0, dirty: 2 })).toMatch(/Nothing was committed on the branch flowbench\/r1; 2 changed files are left uncommitted in the run's checkout\. /);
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
    // the item reaches the agent where its brief names it, and nowhere else (no words of the engine's own)
    expect(f.calls.find((c) => c.key === 'build.implement.2')!.prompt).toContain('your one item: - T2: two\n');
    expect(f.calls.find((c) => c.key === 'build.implement.2')!.prompt).not.toMatch(/Item 2:/);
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
    expect(f.state.halted).toMatchObject({ key: 'build.run-tests', reason: 'Sent back 3 times; no tries left' });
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

  it('an agent that wrote its outputs but ends on a question asks the person when its step may ask; otherwise its step is done', async () => {
    const q = 'I wrote the spec. Should admins see the audit log too?';
    let asked = 0;
    const f = make({
      agent: (c, x) => {
        if (c.key === 'ship.spec' && !asked++) return done(q);
        if (c.key === 'ship.plan') return done('Plan written. Want me to split task 2?');
        return working(c, x);
      },
    });
    expect(await drive(f.io)).toEqual({ k: 'waiting' });
    expect(f.questions.get('ship.spec')).toBe(q);
    f.answerAsk('ship.spec', 'Yes, admins too.');
    await drive(f.io);
    expect(f.calls.filter((c) => c.key === 'ship.spec')[1]).toMatchObject({ fresh: false, say: 'Yes, admins too.' });
    // the plan's step may not ask: its question does not stop the run
    f.answerGate('ship.approve-spec', 'approve');
    await drive(f.io);
    expect(f.calls.some((c) => c.key === 'ship.plan')).toBe(true);
    expect(f.questions.has('ship.plan')).toBe(false);
    expect(f.calls.some((c) => c.key.startsWith('build.'))).toBe(true);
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

  it('the same question back three times in a row, answered each time, halts the step instead of going round', async () => {
    const f = make({ agent: () => done('I think I am finished.'), missing: (_k, paths) => paths });
    let asked = 0;
    f.io.ask = async () => {
      asked++;
      return 'Banana';
    };
    expect(await drive(f.io)).toEqual({ k: 'halted' });
    expect(asked).toBe(2);
    expect(f.state.halted).toMatchObject({ key: 'ship.spec', reason: 'spec-writer ended 3 times without writing spec.md; it stops here so it does not go round in circles' });
  });

  it('ending without the same output three times halts however the agent words it', async () => {
    let n = 0;
    const f = make({ agent: () => done(`Not done yet, take ${++n}.`), missing: (_k, paths) => paths });
    let asked = 0;
    f.io.ask = async () => {
      asked++;
      return 'Write it.';
    };
    expect(await drive(f.io)).toEqual({ k: 'halted' });
    expect(asked).toBe(2);
    expect(f.state.halted?.reason).toMatch(/^spec-writer ended 3 times without writing spec\.md/);
  });

  it('the very same question three times halts; different questions go on', async () => {
    const qs = ['Which fruit?', 'Which fruit?', 'Which colour?', 'Which fruit?', 'Which fruit?', 'Which fruit?'];
    let n = 0;
    const f = make({ agent: () => done(qs[n++] ?? 'Which fruit?'), missing: (_k, paths) => paths });
    let asked = 0;
    f.io.ask = async () => {
      asked++;
      return 'Apple';
    };
    expect(await drive(f.io)).toEqual({ k: 'halted' });
    expect(asked).toBe(5);
    expect(f.state.halted?.reason).toMatch(/^spec-writer asked the same thing 3 times/);
  });

  it('a try a loop sent back keeps what it wrote before when it finds nothing to change', async () => {
    let runs = 0;
    const f = make({ script: (args) => (args[0] === 'check' ? runs++ > 0 : true), missing: (k, paths, _f, kept) => (k.startsWith('build.implement.') && runs > 0 && !kept ? paths : []) });
    await drive(f.io);
    f.answerGate('ship.approve-spec', 'approve');
    // the owners sent back find nothing to change: their outputs stand, no question, the check runs again
    expect(await drive(f.io)).toEqual({ k: 'waiting' });
    expect(f.calls.filter((c) => c.key === 'build.implement.1')).toHaveLength(2);
    expect([...f.questions.keys()].filter((k) => k.startsWith('build.implement.'))).toEqual([]);
    expect(runs).toBe(2);
  });

  it('a failed output check goes back to the agent as its own output, at most twice, then halts', async () => {
    const f = make({ script: (args) => (args[2] === 'ship.spec.spec-lint' ? { code: 0, stdout: 'spec.md: behaviour 2 has no example\nSCRIPT FAILED ship.spec.spec-lint exit=1\n', stderr: '' } : true) });
    expect(await drive(f.io)).toEqual({ k: 'halted' });
    const spec = f.calls.filter((c) => c.key === 'ship.spec');
    expect(spec.map((c) => c.say)).toEqual([undefined, 'spec.md: behaviour 2 has no example', 'spec.md: behaviour 2 has no example']);
    expect(f.state.halted).toMatchObject({ key: 'ship.spec', reason: 'spec.md: behaviour 2 has no example' });
  });

  it('a merge conflict halts for the person, naming the files; nothing is redone on its own; no agent is told how to merge', async () => {
    const f = make({ integrate: (b) => (b.includes('fb/build.implement.2') ? 'fb/build.implement.2' : undefined) });
    await drive(f.io);
    f.answerGate('ship.approve-spec', 'approve');
    expect(await drive(f.io)).toEqual({ k: 'halted' });
    expect(f.state.halted?.reason).toBe('Implement · 2 conflicts with work merged since it began in src/math.js. Retry does it again on the run branch as it is now; or merge fb/build.implement.2 into the run branch yourself, then Retry.');
    // Retry knows which work to do again
    expect(f.halts.at(-1)).toMatchObject({ key: 'build.implement', redo: ['build.implement.2'] });
    expect(f.calls.filter((c) => c.key === 'build.implement.2')).toHaveLength(1);
    expect(f.calls.map((c) => c.prompt).join('\n')).not.toMatch(/conflict|merge/i);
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

/* ─────────── copies of a nested workflow: walked by the engine, no runner agent ─────────── */

describe('copies of a nested workflow (engine walk)', () => {
  // the Build block run once per task: a dispatch connection with forEach
  const src = JSON.parse(readFileSync(join(ROOT, 'fixtures/pad-like/workflow.json'), 'utf8')) as { workflows: Array<{ id: string; connections: Array<Record<string, unknown>> }> };
  Object.assign(src.workflows.find((w) => w.id === 'ship')!.connections.find((x) => x.id === 'r6')!, { kind: 'dispatch', forEach: 'tasks', fanOut: 2 });
  const r = runPlan(src);
  if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
  const plan = r.plan;
  const make2 = (o: FakeOptions = {}) => fakeDrive(plan, 'ship', { agent: working, ...o });

  it('walks each copy itself: keys with the copy id, files in its folder, its item for its agents, then merges', async () => {
    const f = make2();
    await drive(f.io);
    f.answerGate('ship.approve-spec', 'approve');
    expect(await drive(f.io)).toEqual({ k: 'waiting' });
    // no runner agent: every session is a step of the workflow, keyed by its copy
    expect(f.calls.map((c) => c.agent)).not.toContain('workflow-runner');
    const inCopies = f.calls.filter((c) => c.key.startsWith('build.')).map((c) => c.key).sort();
    expect(inCopies).toEqual(['build.1.implement.1', 'build.1.write-tests', 'build.2.implement.2', 'build.2.write-tests', 'build.3.implement.3', 'build.3.write-tests']);
    for (const c of f.calls) expect(c.prompt).not.toMatch(/REPORT|fb\.sh|Skill:|Copy \d|\bRun r1\b/);
    // a copy's agents get its item only where their brief names it (finding F1): the per-item step does,
    // the test writer reads no item; its files are in its own folder
    expect(f.calls.find((c) => c.key === 'build.2.implement.2')!.prompt).toContain('your one item: - T2: two\n');
    const tests2 = f.calls.find((c) => c.key === 'build.2.write-tests')!.prompt;
    expect(tests2).not.toMatch(/Item 2:|T2: two/);
    expect(tests2).toContain(`.work/runs/${RUN}/copies/2/tests.md`);
    // inside a copy the item list holds only its item: one owner, in its own worktree
    expect(f.calls.find((c) => c.key === 'build.3.implement.3')!.cwd).toBe('/wt/build.3.implement.3');
    // each copy marked with its item, done, and the copies' files merged into the block's output
    expect(f.fbCalls.find((c) => c.args[0] === 'step' && c.args[2] === 'ship.build.2' && c.args[3] === 'start')!.args[4]).toBe('- T2: two');
    expect(f.state.steps).toMatchObject({ 'ship.build.1': 'done', 'ship.build.2': 'done', 'ship.build.3': 'done', 'build.2.run-tests': 'done', 'ship.build': 'done' });
    expect(f.fbCalls.find((c) => c.args[0] === 'gather')!.args.slice(2)).toEqual(['tests.md', 'ship.build', 'copies/{n}/tests.md']);
  });

  it('a copy\'s loop is its own: a failing check sends back that copy only', async () => {
    let failed = false;
    const f = make2({
      script: (args) => {
        if (args[0] === 'check' && args[2] === 'build.2.run-tests' && !failed) return (failed = true), false;
        return true;
      },
    });
    await drive(f.io);
    f.answerGate('ship.approve-spec', 'approve');
    expect(await drive(f.io)).toEqual({ k: 'waiting' });
    const owners = f.calls.filter((c) => /^build\.\d\.implement/.test(c.key)).map((c) => c.key);
    expect(owners.filter((k) => k === 'build.2.implement.2')).toHaveLength(2);
    expect(owners.filter((k) => k === 'build.1.implement.1')).toHaveLength(1);
    expect(f.fbCalls.some((c) => c.args[0] === 'attempt' && c.args[2] === 'build.2.n7')).toBe(true);
  });

  it('Retry on a halted copy runs it beside the copies still working, not after them', async () => {
    let refused = false;
    let release!: () => void;
    const slow = new Promise<void>((r) => (release = r));
    const order: string[] = [];
    const f = make2({
      agent: async (c, x) => {
        if (c.key === 'build.2.implement.2' && !refused) return (refused = true), { text: 'I cannot do that.', stopReason: 'refusal' };
        if (c.key === 'build.1.implement.1') await slow; // copy 1 is still at work
        order.push(c.key);
        return working(c, x);
      },
    });
    await drive(f.io);
    f.answerGate('ship.approve-spec', 'approve');
    const d = drive(f.io);
    for (let i = 0; i < 50 && !f.halts.some((h) => h.key.startsWith('build.2.')); i++) await new Promise((r) => setTimeout(r, 5));
    const halt = f.halts.find((h) => h.key.startsWith('build.2.'))!;
    // two at once: the halted copy gives up its place, so copy 3 starts while copy 1 works
    for (let i = 0; i < 50 && !order.includes('build.3.implement.3'); i++) await new Promise((r) => setTimeout(r, 5));
    expect(order).toContain('build.3.implement.3');
    expect(f.retry(halt.key)).toBe(true); // the waiting copy took it: no new walk needed
    for (let i = 0; i < 50 && !order.includes('build.2.implement.2'); i++) await new Promise((r) => setTimeout(r, 5));
    // copy 2 went on while copy 1 still worked
    expect(order).toContain('build.2.implement.2');
    expect(order).not.toContain('build.1.implement.1');
    release();
    expect(await d).toEqual({ k: 'waiting' });
    expect(f.state.steps).toMatchObject({ 'ship.build.1': 'done', 'ship.build.2': 'done', 'ship.build.3': 'done' });
  });
});

describe('copies with their own item and checks (examples/dogfood/copies.workflow.json)', () => {
  const r = runPlan(JSON.parse(readFileSync(join(ROOT, 'examples/dogfood/copies.workflow.json'), 'utf8')));
  if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
  const TOPICS = `.work/runs/${RUN}/topics.md`;
  const lister = (c: AgentCall, f: FakeDrive) => {
    if (c.agent === 'lister') f.files.set(TOPICS, '- sand\n- shells\n- waves\n');
    return done();
  };

  it('a copy reads its own list (its item alone), its checks get run files where they are, and a failed check loops that copy at once', async () => {
    let failed = false;
    const f = fakeDrive(r.plan, 'main', {
      agent: lister,
      script: (args) => (args[2] === 'one.2.check' && !failed ? ((failed = true), false) : true),
    });
    expect(await drive(f.io)).toEqual({ k: 'waiting' });
    // its own list, written by the engine, named in place of the parent's
    expect(f.files.get(`.work/runs/${RUN}/copies/2/topics.md`)).toBe('- shells\n');
    const w2 = f.calls.find((c) => c.key === 'one.2.write')!.prompt;
    expect(w2).toContain(`/repo/.work/runs/${RUN}/copies/2/topics.md`);
    expect(w2).not.toContain(`/repo/.work/runs/${RUN}/topics.md`);
    expect(w2).not.toMatch(/Item 2:/);
    // the check runs in the run's worktree: it gets the note and its report where they are
    const check = f.fbCalls.find((c) => c.args[0] === 'check' && c.args[2] === 'one.1.check')!;
    expect(check.args.slice(-2)).toEqual([`/repo/.work/runs/${RUN}/copies/1/note.md`, `/repo/.work/runs/${RUN}/copies/1/reports/check-1.md`]);
    // copy 2 went round its own loop; the feedback is the script's words, never the engine's lines
    expect(f.calls.filter((c) => c.key === 'one.2.write')).toHaveLength(2);
    const attempt = f.fbCalls.find((c) => c.args[0] === 'attempt' && c.args[2] === 'one.2.d4')!;
    expect(attempt.args.join(' ')).not.toMatch(/VERDICT|one\.2\.check exit/);
    expect(f.state.steps).toMatchObject({ 'main.each.1': 'done', 'main.each.2': 'done', 'main.each.3': 'done', 'main.each': 'done' });
  });
});
