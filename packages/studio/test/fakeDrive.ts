/**
 * An in-memory DriveIO for engine tests: fb.sh's state machine (step, halt, attempt, wait,
 * next-path, integrate, gather) kept in a map, agents and scripts answered by the test. It mirrors
 * how manager.ts uses drive(): a walk ends when everything waits on the person; the test answers
 * (a gate, a question) and drives again.
 */
import type { RunPlan } from '@flowbench/core';
import type { AgentCall, AgentEnd, DriveIO } from '../src/runs/drive.js';
import type { FbOptions, FbResult, FbState } from '../src/runs/fb.js';
import { inCopy } from '../src/runs/walk.js';

export interface FakeDrive {
  io: DriveIO;
  state: FbState;
  /** Files the run has (run-relative paths filled with the run id), as agents wrote them. */
  files: Map<string, string>;
  /** Every agent call, in order. */
  calls: AgentCall[];
  /** Every fb.sh call, in order. */
  fbCalls: Array<{ args: string[]; opts?: FbOptions }>;
  /** Halts, as the engine records them for Retry. */
  halts: Array<{ key: string; loop?: string; inst?: string; redo?: string[] }>;
  notices: string[];
  /** Instances that began afresh, in order. */
  begun: string[];
  /** Where each instance works (its worktree), once made. */
  cwds: Map<string, string>;
  /** How each instance's lane ended. */
  settled: Map<string, { state: string; result: string }>;
  /** Questions put on a card: key → question. */
  questions: Map<string, string>;
  /** Answer a gate the way fb.sh gate does. */
  answerGate(key: string, decision: string, comment?: string): void;
  /** Answer an agent's question (the next drive gives it to the same session). */
  answerAsk(key: string, text: string): void;
  /** Retry on a halt the way the app does (`fb.sh step <key> start`); true when a copy waiting on it took it. */
  retry(key: string): boolean;
  abort: AbortController;
}

export interface FakeOptions {
  /** How an agent's turn ends (default: DONE). */
  agent?: (c: AgentCall, f: FakeDrive) => AgentEnd | Promise<AgentEnd>;
  /** A script or check: true passes, false fails (default: passes). */
  script?: (args: string[], opts: FbOptions | undefined, f: FakeDrive) => boolean | FbResult | Promise<boolean | FbResult>;
  /** The outputs an instance has not written (default: none missing). */
  missing?: (key: string, paths: string[], f: FakeDrive, kept?: boolean) => string[];
  /** The branch integrate fails on (default: none). */
  integrate?: (branches: string[]) => string | undefined;
  /** The run checkout as the run ends (commits since it began, files left uncommitted). */
  work?: { commits?: number; dirty: number };
  /** State the run already has (a resume). */
  state?: Partial<FbState>;
}

export const RUN = 'r1';
/** A turn that ended on its own (end_turn) with these words. */
export const done = (text = 'Done.'): AgentEnd => ({ text, last: text, stopReason: 'end_turn' });

export function fakeDrive(plan: RunPlan, workflow: string, o: FakeOptions = {}): FakeDrive {
  const state: FbState = { steps: {}, gates: {}, loops: {}, retries: [], waits: [], ...o.state };
  const abort = new AbortController();
  const sessions = new Set<string>();
  const answers = new Map<string, string>();
  const branches = new Map<string, string>();
  const targets = new Map<string, string>();
  const tries = new Map<string, number>();
  const feedbacks = new Map<string, string>();
  const never = <T>() => new Promise<T>(() => undefined);
  const retries = new Map<string, (v: true) => void>();
  const ok = (stdout = ''): FbResult => ({ code: 0, stdout, stderr: '' });
  const clear = (k: string) => {
    for (const s of Object.keys(state.steps)) if (s === k || s.startsWith(`${k}.`)) delete state.steps[s];
    delete state.gates[k];
  };

  const f: FakeDrive = {
    state,
    files: new Map(),
    calls: [],
    fbCalls: [],
    halts: [],
    notices: [],
    begun: [],
    cwds: new Map(),
    settled: new Map(),
    questions: new Map(),
    abort,
    answerGate(key, decision, comment) {
      state.gates[key] = { decision, ...(comment ? { comment } : {}) };
      state.steps[key] = decision === 'approve' ? 'done' : 'rejected';
    },
    answerAsk(key, text) {
      answers.set(key, text);
      f.questions.delete(key);
    },
    retry(key) {
      state.steps[key] = 'start';
      if (state.halted?.key === key) delete state.halted;
      const w = [...retries.keys()].find((k) => inCopy(key, k));
      if (!w) return false;
      const go = retries.get(w)!;
      retries.delete(w);
      go(true);
      return true;
    },
    io: undefined as never,
  };

  async function fb(args: string[], _stdin?: string, opts?: FbOptions): Promise<FbResult> {
    f.fbCalls.push({ args, ...(opts ? { opts } : {}) });
    const [cmd, , key, ...rest] = args;
    switch (cmd) {
      case 'step':
        state.steps[key!] = rest[0] as FbState['steps'][string];
        return ok();
      case 'halt':
        state.halted = { key: key!, reason: rest[0] ?? '' };
        state.steps[key!] = 'blocked';
        return ok();
      case 'attempt': {
        const max = Number(rest[0]);
        const flag = (x: string | undefined) => x === '--feedback' || x === '--feedback-from';
        const resets = rest.slice(1).filter((x, i, a) => !flag(x) && !flag(a[i - 1]));
        const k = (state.loops[key!] ?? 0) + 1;
        if (k > max) return ok(`EXHAUSTED ${max}/${max}\n`);
        state.loops[key!] = k;
        state.retries = state.retries.filter((r) => r.loop !== key);
        state.retries.push({ loop: key!, k, max });
        if (resets[0]) targets.set(key!, resets[0]);
        const fi = rest.findIndex((x) => x === '--feedback');
        if (fi >= 0) feedbacks.set(key!, rest[fi + 1]!);
        for (const r of resets) clear(r);
        return ok(`ATTEMPT ${k}/${max}\n`);
      }
      case 'config':
        return ok(`<${args[1]}>\n`);
      case 'feedback':
        return ok(feedbacks.get(key!) ?? '');
      case 'wait':
        state.steps[key!] ??= 'start';
        return ok();
      case 'next-path': {
        const last = rest.includes('--last');
        const n = (tries.get(key!) ?? 0) + (last ? 0 : 1);
        tries.set(key!, n);
        return ok(`NEXT .work/runs/${RUN}/${key!.replace('{attempt}', String(n))}\n`);
      }
      case 'script':
      case 'check': {
        const r = o.script ? await o.script(args, opts, f) : true;
        if (typeof r !== 'boolean') return r;
        const word = cmd === 'check' ? (r ? 'VERDICT PASS' : 'VERDICT FAIL') : r ? 'SCRIPT OK' : 'SCRIPT FAILED';
        state.steps[key!] = r ? 'done' : 'failed';
        return ok(`${word} ${key}${r ? '' : ' exit=1'}\n`);
      }
      case 'integrate': {
        const bad = o.integrate?.(args.slice(2));
        return ok(bad ? `conflict in src/math.js\nCONFLICT ${bad}\nINTEGRATE FAILED ${bad}\n` : 'INTEGRATE OK\n');
      }
      default:
        return ok(); // log, commit, gather
    }
  }

  f.io = {
    runId: RUN,
    plan,
    workflow,
    signal: abort.signal,
    fb,
    state: async () => structuredClone(state),
    loopTarget: (loop) => targets.get(loop),
    read: (p) => f.files.get(p),
    write: (p, text) => void f.files.set(p, text),
    copy: (from, to) => {
      const t = f.files.get(from);
      if (t !== undefined) f.files.set(to, t);
    },
    worktree: (key) => {
      f.cwds.set(key, `/wt/${key}`);
      return { dir: `/wt/${key}`, branch: `fb/${key}` };
    },
    async agent(c) {
      f.calls.push(c);
      sessions.add(c.key);
      return o.agent ? o.agent(c, f) : done();
    },
    hasSession: (key) => sessions.has(key),
    forget: (key) => void sessions.delete(key),
    takeAnswer: (key) => {
      const a = answers.get(key);
      answers.delete(key);
      return a;
    },
    takeRetryNote: () => undefined,
    asked: (key) => f.questions.get(key),
    ask: (key, _who, _step, q) => {
      f.questions.set(key, q);
      return never();
    },
    gate: () => never(),
    retried: (key) => new Promise<true>((resolve) => retries.set(key, resolve)),
    unwait: () => undefined,
    halted: (key, why) => void f.halts.push({ key, ...(why.loop ? { loop: why.loop.key } : {}), ...(why.inst ? { inst: why.inst } : {}), ...(why.redo ? { redo: why.redo } : {}) }),
    notice: (t) => void f.notices.push(t),
    branchOf: (key) => branches.get(key),
    workState: () => o.work ?? { dirty: 0 },
    setBranch: (key, b) => void branches.set(key, b),
    runFiles: `/repo/.work/runs/${RUN}`,
    begin: (key) => void f.begun.push(key),
    cwdOf: (key) => f.cwds.get(key),
    missing: (key, paths, kept) => (o.missing ? o.missing(key, paths, f, kept) : []),
    commit: (key) => (key.includes('wt') ? undefined : `fb/${key}`),
    settle: (key, st, result) => void f.settled.set(key, { state: st, result }),
  };
  return f;
}
