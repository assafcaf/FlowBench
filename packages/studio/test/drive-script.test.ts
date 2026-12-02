/**
 * A script or check step in the engine (drive.ts) with a fake DriveIO: it runs under the step's own
 * time limit, not fb.sh's bookkeeping limit, and Stop ends it (and the walk) while it runs.
 */
import type { PlanScript, RunPlan } from '@flowbench/core';
import { describe, expect, it } from 'vitest';
import { drive, scriptLimitMs, type DriveIO } from '../src/runs/drive.js';
import type { FbOptions, FbResult, FbState } from '../src/runs/fb.js';

const script = (o: Partial<PlanScript> = {}): PlanScript => ({
  id: 'tests',
  key: 'main.tests',
  name: 'Run tests',
  kind: 'script',
  script: 'run-tests',
  args: [],
  tries: [],
  pass: { go: { skip: [] } },
  fail: { halt: true },
  ...o,
});

const planOf = (s: PlanScript): RunPlan => ({
  format: 'flowbench.runplan/v1',
  workflows: {
    main: {
      id: 'main',
      name: 'Main',
      isRoot: true,
      stages: [['start'], [s.id], ['done']],
      steps: {
        start: { id: 'start', key: 'main.start', name: 'Start', kind: 'trigger' },
        [s.id]: s,
        done: { id: 'done', key: 'main.done', name: 'Done', kind: 'end', result: 'success' },
      },
    },
  },
  entries: [{ command: 'main', workflow: 'main', trigger: 'start' }],
});

/** A DriveIO over an in-memory state; `run` answers the script call. */
function fakeIO(plan: RunPlan, run: (args: string[], opts?: FbOptions) => Promise<FbResult>) {
  const state: FbState = { steps: {}, gates: {}, loops: {}, retries: [], waits: [] };
  const abort = new AbortController();
  const calls: Array<{ args: string[]; opts?: FbOptions }> = [];
  const ok = (stdout = ''): FbResult => ({ code: 0, stdout, stderr: '' });
  const none = () => {
    throw new Error('not used by this plan');
  };
  const io: DriveIO = {
    runId: 'r1',
    plan,
    workflow: 'main',
    signal: abort.signal,
    async fb(args, _stdin, opts) {
      calls.push({ args, ...(opts ? { opts } : {}) });
      const [cmd, , key, status] = args;
      if (cmd === 'step') state.steps[key!] = status as FbState['steps'][string];
      if (cmd === 'halt') state.halted = { key: key! };
      if (cmd === 'script' || cmd === 'check') return run(args, opts);
      return ok();
    },
    state: async () => structuredClone(state),
    loopTarget: () => undefined,
    read: () => undefined,
    copy: none,
    write: none,
    worktree: none,
    agent: none,
    hasSession: () => false,
    forget: () => undefined,
    takeAnswer: () => undefined,
    takeRetryNote: () => undefined,
    asked: () => undefined,
    ask: none,
    gate: none,
    retried: none,
    unwait: () => undefined,
    halted: () => undefined,
    notice: () => undefined,
    branchOf: () => undefined,
    setBranch: () => undefined,
    runFiles: '.work/runs/r1',
    begin: () => undefined,
    missing: () => [],
    commit: () => undefined,
    settle: () => undefined,
    cwdOf: () => undefined,
    workState: () => ({ dirty: 0 }),
  };
  return { io, calls, abort, state };
}

describe('engine: script and check steps', () => {
  it('a step with no timeout runs with no time limit, not fb.sh\'s 60 s bookkeeping limit', async () => {
    const f = fakeIO(planOf(script()), async (args) => ({ code: 0, stdout: `SCRIPT OK ${args[2]}\n`, stderr: '' }));
    expect(await drive(f.io)).toEqual({ k: 'end', result: 'success' });
    const call = f.calls.find((c) => c.args[0] === 'script')!;
    expect(call.opts?.timeoutMs).toBe(0);
    expect(call.opts?.signal).toBe(f.io.signal);
  });

  it('a step with its own timeout gets that limit plus a grace period, so fb.sh reports the timeout itself', async () => {
    const f = fakeIO(planOf(script({ kind: 'check', timeout: 600 })), async (args) => ({ code: 0, stdout: `VERDICT PASS ${args[2]}\n`, stderr: '' }));
    await drive(f.io);
    const call = f.calls.find((c) => c.args[0] === 'check')!;
    expect(call.args).toContain('--timeout');
    expect(call.opts?.timeoutMs).toBe(scriptLimitMs(600));
    expect(scriptLimitMs(600)).toBeGreaterThan(600_000);
  });

  it('Stop while the script runs ends the call and the walk: no halt, nothing after it', async () => {
    let started!: () => void;
    const running = new Promise<void>((r) => (started = r));
    const f = fakeIO(planOf(script()), (_args, opts) => {
      started();
      // a long script: it ends only when its signal is aborted, as shellFb kills the process tree then
      return new Promise((resolve) => opts!.signal!.addEventListener('abort', () => resolve({ code: 143, stdout: '', stderr: 'Stopped.\n' })));
    });
    const out = drive(f.io);
    await running;
    f.abort.abort();
    expect(await out).toEqual({ k: 'stopped' });
    expect(f.state.halted).toBeUndefined();
    expect(f.state.steps['main.done']).toBeUndefined();
  });
});
