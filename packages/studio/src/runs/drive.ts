/**
 * The run engine (docs/engine.md): the app walks a run's plan itself, the way a workflow engine's
 * controller does, instead of an LLM orchestrator following prose. Every agent step is its own
 * session that the app starts and owns, so a question an agent asks reaches the person as that
 * agent's card, and the answer, or anything the person writes to it, goes straight into that
 * agent's session. Nobody relays.
 *
 * State stays where it always was: the run folder, through fb.sh (state lines, waits, loops,
 * logs), so every reader of a run (the run page, history, update, copies) reads an engine run the
 * same way. The walk is a pure function of that state: it can stop at any point (a stop, a
 * server restart) and start again from the top, skipping what is done.
 *
 * Generic for any workflow: it knows step kinds, routes and loops, never a workflow's names.
 */
import type { PlanAgent, PlanGate, PlanItems, PlanLoop, PlanRoute, PlanScript, PlanStep, PlanWf, PlanWorkflow, RunPlan } from '@flowbench/core';
import type { FbOptions, FbResult, FbState } from './fb.js';
import { listItems } from './copies.js';

/** What one step, a stage or a workflow comes to. */
export type Outcome =
  | { k: 'done' }
  /** Waits on the person (a gate, a question), with nothing else left to do. */
  | { k: 'waiting' }
  | { k: 'halted' }
  | { k: 'stopped' }
  /** A loop sent the run back: walk again from the top. */
  | { k: 'again' }
  /** An exhausted loop sends the run to this step. */
  | { k: 'jump'; to: string }
  /** An End step ran. */
  | { k: 'end'; result: string };

/** How an agent's turn ended: its REPORT line (after the instance name), its last words. */
export interface AgentEnd {
  report?: { word: string; rest: string };
  text: string;
  /** What it said after its last tool call: its last message, whole. */
  last?: string;
  /** The turn was cut short (Stop, an error). */
  stopped?: boolean;
  error?: string;
}

/** One agent instance to run or continue: the engine's whole view of a session. */
export interface AgentCall {
  /** State key of the instance: `<wf>.<id>` or `<wf>.<id>.<n>`. */
  key: string;
  /** The step's name and kind word, for the lane. */
  step: string;
  agent: string;
  /** "Run <id>. Job: …" or "Run <id>. Skill: … Copy n." — the first message of a new session. */
  prompt: string;
  /** The item's line, when it works on one. */
  item?: string;
  /** Its own git worktree, when its agent works in one (else the run checkout). */
  cwd?: string;
  /** A new try (a loop sent the run back): a fresh session, never the earlier one's. */
  fresh: boolean;
  /** What to tell an existing session (an answer, a nudge, the person's retry note). */
  say?: string;
}

/** What the engine needs from the app (manager.ts), and nothing else. */
export interface DriveIO {
  runId: string;
  plan: RunPlan;
  /** The root workflow. */
  workflow: string;
  signal: AbortSignal;
  /** One fb.sh call; `opts` sets its time limit and what stops it (a script or check step). */
  fb(args: string[], stdin?: string, opts?: FbOptions): Promise<FbResult>;
  state(): Promise<FbState>;
  /** The loop each RETRY line goes back to (`loops/<loop>.target`). */
  loopTarget(loop: string): string | undefined;
  /** A run file or repo file, as text (run paths from the run folder, others from the run checkout). */
  read(path: string): string | undefined;
  /** Copy a file the run has to another path (a nested workflow's own input). */
  copy(from: string, to: string): void;
  /** Make the git worktree an instance works in; returns its folder and branch. */
  worktree(key: string): { dir: string; branch: string };
  /** Run an agent instance (a new session, or its session continued) until its turn ends. */
  agent(c: AgentCall): Promise<AgentEnd>;
  /** Whether the instance has a session the engine can continue. */
  hasSession(key: string): boolean;
  /** Forget an instance's session (a new try starts afresh). */
  forget(key: string): void;
  /** Its answer, when the person already answered its question (e.g. while no drive ran). */
  takeAnswer(key: string): string | undefined;
  /** The note the person gave with Retry on a halt at this key, once. */
  takeRetryNote(key: string): string | undefined;
  /** The question an instance asked that is still open (no answer yet), if any. */
  asked(key: string): string | undefined;
  /** Put the agent's question on its card; resolves with the person's answer. */
  ask(key: string, who: string, step: string, question: string): Promise<string>;
  /** Resolves once the gate is answered (its wait file is written). */
  gate(key: string): Promise<true>;
  /** Stop waiting for an answer at this key (the walk ends; the card stays open). */
  unwait(key: string): void;
  /** Remember why a halt happened, for Retry. */
  halted(key: string, why: { loop?: PlanLoop; inst?: string }): void;
  /** A line in the run's own voice. */
  notice(text: string): void;
  /** The branch an instance worked on (what it reported, else its worktree's, else the log's). */
  branchOf(key: string): string | undefined;
  /** Record the branch an instance reported. */
  setBranch(key: string, branch: string): void;
}

/**
 * Counts the step executors that can still make progress. One that waits on the person steps
 * out; when every one waits, the waiters are let go (the walk ends; an answer starts it again).
 */
export class Pause {
  private active = 0;
  private waiters = new Set<() => void>();
  begin(): void {
    this.active++;
  }
  end(): void {
    this.active--;
    this.check();
  }
  /** Wait on `p` while counting as idle; `undefined` when everything else waits too. */
  async wait<T>(p: Promise<T>, cancel: () => void): Promise<T | undefined> {
    let release!: () => void;
    const released = new Promise<undefined>((r) => (release = () => r(undefined)));
    this.waiters.add(release);
    this.active--;
    this.check();
    try {
      const v = await Promise.race([p, released]);
      if (v === undefined) cancel();
      return v;
    } finally {
      this.waiters.delete(release);
      this.active++;
    }
  }
  private check(): void {
    if (this.active > 0) return;
    for (const w of [...this.waiters]) w();
  }
  /** Release every waiter (stop). */
  releaseAll(): void {
    for (const w of [...this.waiters]) w();
  }
}

const DONE: Outcome = { k: 'done' };

/** Run tasks side by side, each counted as one that can make progress (the caller steps out meanwhile). */
export async function fork<T>(pause: Pause, tasks: Array<() => Promise<T>>): Promise<T[]> {
  if (tasks.length === 1) return [await tasks[0]!()];
  for (let i = 0; i < tasks.length; i++) pause.begin();
  pause.end();
  try {
    return await Promise.all(tasks.map((t) => t().finally(() => pause.end())));
  } finally {
    pause.begin();
  }
}
const has = (st: FbState, key: string) => st.steps[key];
const isOver = (s: string | undefined) => s === 'done' || s === 'skip';

/** `{run}`, `{item}` and `{copy}` filled in. */
export const fill = (p: string, run: string, item?: number, copy?: string): string =>
  p.replace(/\{run\}/g, run).replace(/\{item\}/g, item !== undefined ? String(item) : '1').replace(/\{copy\}/g, copy ?? '1');

/** The last REPORT line of a message, for the instance `me`: its word and the rest. */
export function parseReport(text: string, me?: string): { word: string; rest: string } | undefined {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/^[\s>*-]*`*/, '').replace(/`*\s*$/, ''));
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i]!.match(/^REPORT (\S+) (DONE|ASK|BLOCKED)\b\s*(.*)$/);
    if (!m) continue;
    if (me && m[1] !== me) continue;
    return { word: m[2]!, rest: m[3]!.trim() };
  }
  return undefined;
}

/** The items of a list: its item lines (or those matching `match`), or a JSON array's elements. */
export function itemsIn(text: string, match?: string): string[] {
  const t = text.trim();
  if (!match && t.startsWith('[')) {
    try {
      const a = JSON.parse(t) as unknown;
      if (Array.isArray(a)) return a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x)));
    } catch {
      /* not JSON: lines */
    }
  }
  return listItems(text, match).map((l) => l.trim());
}

/**
 * The question an agent asks, whole: its last message with the REPORT line taken out, so the
 * person reads everything it wrote around the question (options, examples), not only that line.
 */
export function askText(last: string | undefined, rest: string): string {
  const body = (last ?? '')
    .split(/\r?\n/)
    .filter((l) => !/^[\s>*-]*`*REPORT \S+ (DONE|ASK|BLOCKED)\b/.test(l))
    .join('\n')
    .trim();
  if (!body) return rest;
  return rest && !body.includes(rest) ? `${body}\n\n${rest}` : body;
}

const lastLines = (t: string, n = 3) => t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-n).join(' ').slice(0, 400);
const lastLine = (t: string) => t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).at(-1) ?? '';

/** Run the plan from the run's state until it ends, waits on the person, halts or is stopped. */
export async function drive(io: DriveIO): Promise<Outcome> {
  const pause = new Pause();
  const onAbort = () => pause.releaseAll();
  io.signal.addEventListener('abort', onAbort);
  try {
    for (let pass = 0; pass < 500; pass++) {
      if (io.signal.aborted) return { k: 'stopped' };
      pause.begin();
      let o: Outcome;
      try {
        o = await walk(io, pause, io.workflow, undefined, undefined);
      } finally {
        pause.end();
      }
      if (o.k === 'again') continue;
      if (o.k === 'end') {
        await io.fb(['log', io.runId, `Run finished: ${o.result}`]);
        return o;
      }
      return o;
    }
    io.notice('The run went round its loops too many times in one go; it stops here. Resume carries on.');
    return { k: 'stopped' };
  } finally {
    io.signal.removeEventListener('abort', onAbort);
  }
}

/** The `Retry <k>/<max> · loop <loop>` line for a key the run goes back to, if it does. */
async function retryFor(io: DriveIO, key: string): Promise<string | undefined> {
  const st = await io.state();
  for (const r of st.retries) {
    const t = io.loopTarget(r.loop);
    if (t && (t === key || key.startsWith(`${t}.`))) return `Retry ${r.k}/${r.max} · loop ${r.loop}`;
  }
  return undefined;
}

/** Walk one workflow's stages in order. `copy`: not used by the engine itself (copies are runner sessions). */
async function walk(io: DriveIO, pause: Pause, wfId: string, retry: string | undefined, from: number | undefined): Promise<Outcome> {
  const wf = io.plan.workflows[wfId];
  if (!wf) {
    io.notice(`The workflow ${wfId} is not in this run's plan.`);
    return { k: 'halted' };
  }
  for (let i = from ?? 1; i < wf.stages.length; i++) {
    if (io.signal.aborted) return { k: 'stopped' };
    const ids = wf.stages[i]!.filter((id) => wf.steps[id]?.kind !== 'trigger');
    const outs = await fork(
      pause,
      ids.map((id) => () => runStep(io, pause, wf, wf.steps[id]!, retry)),
    );
    const pick = pickOutcome(outs);
    if (pick.k === 'done') continue;
    if (pick.k === 'jump') {
      const target = wf.steps[pick.to];
      if (!target) return { k: 'halted' };
      const o = await runStep(io, pause, wf, target, retry);
      if (o.k !== 'done') return o;
      const at = wf.stages.findIndex((s) => s.includes(pick.to));
      return walk(io, pause, wfId, retry, at > 0 ? at + 1 : 1);
    }
    return pick;
  }
  // a workflow with no End reached: it is done
  return DONE;
}

/** The outcome of a stage: stopped > again > jump > end > halted > waiting > done. */
export function pickOutcome(outs: Outcome[]): Outcome {
  const rank: Outcome['k'][] = ['stopped', 'again', 'jump', 'end', 'halted', 'waiting', 'done'];
  for (const k of rank) {
    const o = outs.find((x) => x.k === k);
    if (o) return o;
  }
  return DONE;
}

async function runStep(io: DriveIO, pause: Pause, wf: PlanWf, s: PlanStep, retry: string | undefined): Promise<Outcome> {
  switch (s.kind) {
    case 'trigger':
      return DONE;
    case 'agent':
      return agentStep(io, pause, wf, s, retry);
    case 'script':
    case 'check':
      return scriptStep(io, s);
    case 'gate':
      return gateStep(io, pause, s);
    case 'workflow':
      return workflowStep(io, pause, s, retry);
    case 'end': {
      const st = await io.state();
      if (has(st, s.key) === 'skip') return DONE;
      if (has(st, s.key) !== 'done') await step(io, s.key, 'done');
      if (wf.id === io.workflow) {
        const br = st.branch ? ` Its work is on the branch ${st.branch}.` : '';
        io.notice(`${s.name}: the run is finished (${s.result}).${br}${s.deliver ? ` The workflow asks: "${s.deliver}" Publishing it is yours, with whatever tool your repository uses.` : ''}`);
      }
      return { k: 'end', result: s.result };
    }
  }
}

async function step(io: DriveIO, key: string, status: string, note?: string): Promise<void> {
  const r = await io.fb(['step', io.runId, key, status, ...(note ? [note] : [])]);
  if (r.code !== 0) throw new Error(lastLine(r.stderr) || `fb.sh step ${key} ${status} failed`);
}

async function halt(io: DriveIO, key: string, reason: string, why: { loop?: PlanLoop; inst?: string } = {}): Promise<Outcome> {
  await io.fb(['halt', io.runId, key, reason.replace(/\s+/g, ' ').slice(0, 500)]);
  io.halted(key, why);
  return { k: 'halted' };
}

/** Mark the steps a branch leaves out (only those not started). */
async function applySkips(io: DriveIO, skips: string[]): Promise<void> {
  if (!skips.length) return;
  const st = await io.state();
  for (const k of skips) if (!has(st, k)) await step(io, k, 'skip');
}

/** Take a route: go on (marking skips), a loop, or a halt. */
async function route(io: DriveIO, r: PlanRoute, haltKey: string, feedback: string[], why: string): Promise<Outcome> {
  if ('go' in r) {
    await applySkips(io, r.go.skip);
    return DONE;
  }
  if ('halt' in r) return halt(io, haltKey, why);
  return takeLoop(io, r.loop, feedback, haltKey);
}

/** `fb.sh attempt`: back to the loop's target, or (out of tries) a halt or the exhausted step. */
async function takeLoop(io: DriveIO, loop: PlanLoop, feedback: string[], haltKey: string): Promise<Outcome> {
  const r = await io.fb(['attempt', io.runId, loop.key, String(loop.max), ...feedback, ...loop.resets]);
  const line = lastLine(r.stdout);
  const m = line.match(/^ATTEMPT (\d+)\/(\d+)$/);
  if (m) {
    for (const k of loop.resets) io.forget(k);
    io.notice(`Sent back · try ${m[1]} of ${m[2]}.`);
    return { k: 'again' };
  }
  if (/^EXHAUSTED/.test(line)) {
    if (loop.exhausted === 'halt') return halt(io, haltKey, `sent back ${loop.max} times`, { loop });
    return { k: 'jump', to: loop.exhausted };
  }
  return halt(io, haltKey, lastLine(r.stderr) || `fb.sh attempt ${loop.key} failed`);
}

/* ─────────── gates ─────────── */

async function gateStep(io: DriveIO, pause: Pause, s: PlanGate): Promise<Outcome> {
  for (;;) {
    const st = await io.state();
    const status = has(st, s.key);
    const g = st.gates[s.key];
    if (status === 'skip') return DONE;
    if (status === 'blocked') return { k: 'halted' };
    if ((status === 'done' || status === 'rejected') && g) {
      const r = s.routes[g.decision];
      if (!r) return halt(io, s.key, `"${g.decision}" is not an answer of this gate`);
      return route(io, r, s.key, g.comment ? ['--feedback', g.comment] : [], `${s.name}: ${g.decision}`);
    }
    if (status === 'done') return DONE;
    const args = ['wait', io.runId, s.key, 'gate', s.question, '--answers', s.answers.join(',')];
    if (s.commentOn.length) args.push('--comment-on', s.commentOn.join(','));
    if (s.show.length) args.push('--show', s.show.map((p) => fill(p, io.runId)).join(','));
    if (s.ask) args.push('--ask', s.ask);
    const w = await io.fb(args);
    if (w.code !== 0) return halt(io, s.key, lastLine(w.stderr) || 'The gate could not be asked.');
    if (status !== 'start') await step(io, s.key, 'start');
    const ok = await pause.wait(io.gate(s.key), () => io.unwait(s.key));
    if (ok === undefined) return io.signal.aborted ? { k: 'stopped' } : { k: 'waiting' };
  }
}

/* ─────────── scripts and checks ─────────── */

/**
 * The limit for a script or check step: no limit when the step sets none, else its own timeout
 * plus a grace period, since fb.sh enforces the step's timeout itself and reports it as a failure.
 */
export const scriptLimitMs = (timeoutS?: number): number => (timeoutS ? timeoutS * 1000 + 30_000 : 0);

async function scriptStep(io: DriveIO, s: PlanScript): Promise<Outcome> {
  const st = await io.state();
  const status = has(st, s.key);
  if (status === 'skip') return DONE;
  if (status === 'blocked') return { k: 'halted' };
  if (status === 'done') return s.kind === 'check' ? route(io, s.pass, s.key, [], '') : DONE;
  const resumeFail = status === 'failed';
  // each `{attempt}` path: a number that grows with every try (the same one when a failed try resumes)
  const nums = new Map<string, string>();
  for (const t of s.tries) {
    const r = await io.fb(['next-path', io.runId, t, ...(resumeFail ? ['--last'] : [])]);
    const p = r.stdout.match(/^NEXT (\S+)$/m)?.[1];
    if (!p) return halt(io, s.key, lastLine(r.stderr) || `fb.sh next-path ${t} failed`);
    nums.set(t, p);
  }
  const at = (p: string) => {
    let out = fill(p, io.runId);
    for (const [t, full] of nums) {
      const rel = full.replace(new RegExp(`^\\.work/runs/${io.runId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`), '');
      out = out.split(fill(`.work/runs/{run}/${t}`, io.runId)).join(full).split(fill(t, io.runId)).join(rel);
    }
    return out;
  };
  let output = '';
  let passed: boolean;
  if (resumeFail) passed = false;
  else {
    const args = [s.kind, io.runId, s.key, ...(s.timeout ? ['--timeout', String(s.timeout)] : []), ...(s.stdout ? ['--stdout', at(s.stdout)] : []), s.script, ...s.args.map(at)];
    // the step's own timeout, not the bookkeeping limit; Stop ends the script and what it started
    const r = await io.fb(args, undefined, { timeoutMs: scriptLimitMs(s.timeout), signal: io.signal });
    if (io.signal.aborted) return { k: 'stopped' };
    output = r.stdout + r.stderr;
    const line = lastLine(r.stdout);
    if (new RegExp(`^(VERDICT PASS|SCRIPT OK) ${s.key.replace(/\./g, '\\.')}`).test(line)) passed = true;
    else if (new RegExp(`^(VERDICT FAIL|SCRIPT FAILED) ${s.key.replace(/\./g, '\\.')}`).test(line)) passed = false;
    else return halt(io, s.key, lastLine(r.stderr) || line || `${s.script} did not say how it ended`);
  }
  if (passed) return route(io, s.pass, s.key, [], '');
  if (s.kind === 'script') return halt(io, s.key, lastLines(output) || `${s.script} failed`);
  const fb = s.failReport && io.read(fill(`.work/runs/{run}/${at(s.failReport)}`, io.runId)) !== undefined ? ['--feedback-from', at(s.failReport)] : ['--feedback', lastLines(output) || `${s.script} failed`];
  return route(io, s.fail, s.key, fb, lastLines(output) || `${s.script} failed`);
}

/* ─────────── agent steps ─────────── */

/** Run instances with at most `max` at once; `first`: start no more after the first DONE. */
async function pool<T>(pause: Pause, n: number, max: number, run: (i: number) => Promise<T>, stopAfter?: (t: T) => boolean): Promise<T[]> {
  const out: T[] = [];
  let next = 0;
  let stop = false;
  const worker = async () => {
    while (!stop && next < n) {
      const i = next++;
      const t = await run(i);
      out[i] = t;
      if (stopAfter?.(t)) stop = true;
    }
  };
  if (!n) return out;
  await fork(pause, Array.from({ length: Math.max(1, Math.min(max, n)) }, () => worker));
  return out;
}

function readItems(io: DriveIO, items: PlanItems): string[] | undefined {
  const text = io.read(fill(items.list, io.runId));
  return text === undefined ? undefined : itemsIn(text, items.match);
}

async function agentStep(io: DriveIO, pause: Pause, wf: PlanWf, s: PlanAgent, retry: string | undefined): Promise<Outcome> {
  const st = await io.state();
  const status = has(st, s.key);
  if (isOver(status)) return DONE;
  if (status === 'blocked') return { k: 'halted' };
  if (s.startedBy) {
    // its own agent step started it (its job file says how): record it once that step is done
    if (!isOver(has(st, wf.steps[s.startedBy]?.key ?? ''))) return DONE;
    if (s.worktree) return integrate(io, s, s.items ? Object.keys(st.steps).filter((k) => k.startsWith(`${s.key}.`) && /^\d+$/.test(k.slice(s.key.length + 1))).sort((a, b) => Number(a.split('.').pop()) - Number(b.split('.').pop())) : [s.key]);
    await step(io, s.key, 'done');
    return DONE;
  }
  if (status !== 'start') await step(io, s.key, 'start');
  if (s.commit) {
    const c = await io.fb(['commit', io.runId, `${wf.id}: before ${s.name}`]);
    if (c.code !== 0) return halt(io, s.key, lastLine(c.stderr) || 'Could not commit the run checkout.');
  }
  const ownRetry = retry ?? (await retryFor(io, s.key));
  if (!s.items) {
    const o = await instance(io, pause, s, s.key, s.me, `Run ${io.runId}. Job: ${s.job}`, undefined, ownRetry);
    if (o.k !== 'done') return o;
    if (s.worktree) return integrate(io, s, [s.key]);
    await step(io, s.key, 'done');
    return DONE;
  }
  const items = readItems(io, s.items);
  if (!items) return halt(io, s.key, `The list ${fill(s.items.list, io.runId)} is not there.`);
  if (!items.length) return halt(io, s.key, `The list ${fill(s.items.list, io.runId)} has no items.`);
  const now = await io.state();
  const todo = items.map((line, i) => ({ n: i + 1, line })).filter((x) => !isOver(has(now, `${s.key}.${x.n}`)));
  const outs = await pool(
    pause,
    todo.length,
    s.items.max,
    async (i) => {
      const { n, line } = todo[i]!;
      const key = `${s.key}.${n}`;
      const r = ownRetry ?? (await retryFor(io, key));
      return instance(io, pause, s, key, `${s.id}-${n}`, `Run ${io.runId}. Job: ${s.job}. Item ${n}: ${line}`, line, r);
    },
    (o) => s.items!.first && o.k === 'done',
  );
  const pick = pickOutcome(outs.filter(Boolean));
  if (pick.k !== 'done') return pick;
  const fin = await io.state();
  const done = items.map((_, i) => `${s.key}.${i + 1}`).filter((k) => has(fin, k) === 'done');
  if (s.items.first ? !done.length : done.length < items.length) return { k: 'waiting' };
  if (s.worktree) return integrate(io, s, done);
  await step(io, s.key, 'done');
  return DONE;
}

/**
 * One agent instance until it reports: a new session with its prompt, or its session continued
 * (after an answer, a retry, a restart). ASK puts the question on its card and waits for the
 * answer, which goes into the same session word for word. A single step's DONE is recorded by its
 * step; an item's here (with its branch, for integrate).
 */
async function instance(io: DriveIO, pause: Pause, s: PlanAgent, key: string, me: string, prompt: string, item: string | undefined, retry: string | undefined): Promise<Outcome> {
  const st = await io.state();
  const status = has(st, key);
  if (isOver(status)) return DONE;
  if (key !== s.key && status !== 'start') await step(io, key, 'start');
  const who = item !== undefined && key !== s.key ? `${s.agent} · ${key.split('.').pop()}` : s.agent;
  /** Wait for the answer to the question on its card; undefined = the walk ends here. */
  const answer = async (q: string): Promise<string | undefined> => pause.wait(io.ask(key, who, s.name, q), () => io.unwait(key));
  const resume = io.hasSession(key);
  const note = io.takeRetryNote(key) ?? (key !== s.key ? undefined : io.takeRetryNote(s.key));
  let say: string | undefined = resume ? io.takeAnswer(key) : undefined;
  if (resume && say === undefined) {
    const open = io.asked(key);
    if (open !== undefined) {
      // it asked before and nobody answered yet: wait for the answer, never nudge it
      say = await answer(open);
      if (say === undefined) return io.signal.aborted ? { k: 'stopped' } : { k: 'waiting' };
    }
  }
  if (resume && say === undefined) say = note ? `The person chose Retry: "${note}". Carry on with your job, and end with your REPORT line.` : 'Carry on with your job from where you stopped, and end with your REPORT line.';
  const first = [prompt, ...(retry ? [retry] : []), ...(note && !resume ? [`The person's note: ${note}`] : [])].join('\n');
  let wt: { dir: string; branch: string } | undefined;
  if (s.worktree && !resume) {
    try {
      wt = io.worktree(key);
    } catch (e) {
      return halt(io, s.key, (e as Error).message, { inst: key });
    }
  }
  let nudged = false;
  let fresh = !resume;
  for (;;) {
    if (io.signal.aborted) return { k: 'stopped' };
    const end = await io.agent({ key, step: s.name, agent: s.agent, prompt: first, ...(item !== undefined ? { item } : {}), ...(wt ? { cwd: wt.dir } : {}), fresh, ...(say !== undefined && !fresh ? { say } : {}) });
    fresh = false;
    say = undefined;
    if (end.stopped) return { k: 'stopped' };
    const rep = end.report ?? parseReport(end.text, me) ?? parseReport(end.text);
    if (!rep) {
      if (end.error && !end.text.trim()) return halt(io, s.key, end.error, { inst: key });
      if (nudged) return halt(io, s.key, `${who} ended without its REPORT line`, { inst: key });
      nudged = true;
      say = 'End with your REPORT line.';
      continue;
    }
    nudged = false;
    if (rep.word === 'ASK') {
      const a = await answer(askText(end.last, rep.rest) || lastLines(end.text, 1));
      if (a === undefined) return io.signal.aborted ? { k: 'stopped' } : { k: 'waiting' };
      say = a;
      continue;
    }
    if (rep.word === 'BLOCKED') return halt(io, s.key, rep.rest || `${who} is blocked`, { inst: key });
    // DONE
    const branch = s.worktree ? (rep.rest.match(/\bbranch=(\S+)/)?.[1] ?? wt?.branch ?? io.branchOf(key)) : undefined;
    if (branch) io.setBranch(key, branch);
    if (key !== s.key) await step(io, key, 'done', branch ? `branch=${branch}` : undefined);
    else await io.fb(['log', io.runId, `REPORT ${me} DONE${branch ? ` branch=${branch}` : ''}`]);
    return DONE;
  }
}

/** Merge the worktree branches of a step's instances into the run branch; a conflict goes back to its owner. */
async function integrate(io: DriveIO, s: PlanAgent, keys: string[]): Promise<Outcome> {
  const branches: Array<{ key: string; branch: string }> = [];
  for (const k of keys) {
    const b = io.branchOf(k);
    if (!b) return halt(io, s.key, `No branch is recorded for ${k}.`);
    branches.push({ key: k, branch: b });
  }
  const r = await io.fb(['integrate', io.runId, ...branches.map((b) => b.branch)]);
  const line = lastLine(r.stdout);
  if (/^INTEGRATE OK/.test(line)) {
    await step(io, s.key, 'done');
    return DONE;
  }
  const bad = line.match(/^INTEGRATE FAILED (\S+)/)?.[1];
  const who = branches.find((b) => b.branch === bad);
  if (!bad || !who) return halt(io, s.key, lastLine(r.stderr) || line || 'Integrate failed.');
  if (s.startedBy) return halt(io, s.key, `${bad} conflicts with the run branch`);
  const loop: PlanLoop = { key: `${s.key}.merge`, max: 2, resets: [who.key], to: s.id, exhausted: 'halt' };
  const fbText = `Your branch ${bad} conflicts with the run branch. Your new worktree starts from the run branch: merge ${bad} into it (git merge ${bad}), resolve every conflict so that both changes work, commit, and report with your new branch.`;
  return takeLoop(io, loop, ['--feedback', fbText], s.key);
}

/* ─────────── nested workflows ─────────── */

async function workflowStep(io: DriveIO, pause: Pause, s: PlanWorkflow, retry: string | undefined): Promise<Outcome> {
  const st = await io.state();
  const status = has(st, s.key);
  if (isOver(status)) return DONE;
  if (status === 'blocked') return { k: 'halted' };
  if (status !== 'start') await step(io, s.key, 'start');
  for (const c of s.copyIn) io.copy(fill(c.from, io.runId), fill(c.to, io.runId));
  const ownRetry = retry ?? (await retryFor(io, s.key));
  if (s.copies) return copies(io, pause, s, s.copies, ownRetry);
  const o = await walk(io, pause, s.workflow, ownRetry, undefined);
  if (o.k === 'done' || (o.k === 'end' && /^success$/i.test(o.result))) {
    await step(io, s.key, 'done');
    return DONE;
  }
  if (o.k === 'end') return halt(io, s.key, `${s.name} ended: ${o.result}`);
  return o;
}

/** A workflow block run as copies: one runner session per item (or one copy), each its own session. */
async function copies(io: DriveIO, pause: Pause, s: PlanWorkflow, c: NonNullable<PlanWorkflow['copies']>, retry: string | undefined): Promise<Outcome> {
  const items = c.items ? readItems(io, c.items) : [undefined];
  if (!items) return halt(io, s.key, `The list ${fill(c.items!.list, io.runId)} is not there.`);
  if (!items.length) return halt(io, s.key, `The list ${fill(c.items!.list, io.runId)} has no items.`);
  const st = await io.state();
  const todo = items.map((line, i) => ({ n: i + 1, line })).filter((x) => !isOver(has(st, `${s.key}.${x.n}`)));
  const runner: PlanAgent = { kind: 'agent', id: s.id, key: s.key, name: s.name, agent: c.runner, job: '', me: c.me, canAsk: false, worktree: false, commit: false, talksTo: [] };
  const outs = await pool(
    pause,
    todo.length,
    c.max,
    async (i) => {
      const { n, line } = todo[i]!;
      const key = `${s.key}.${n}`;
      const now = await io.state();
      if (has(now, key) !== 'start') await step(io, key, 'start', line ?? undefined);
      const prompt = `Run ${io.runId}. Skill: ${c.skill}. Copy ${n}.${line ? ` Item ${n}: ${line}` : ''}`;
      return instance(io, pause, runner, key, c.items ? `${s.id}-${n}` : s.id, prompt, line, retry);
    },
    (o) => c.first && o.k === 'done',
  );
  const pick = pickOutcome(outs.filter(Boolean));
  if (pick.k !== 'done') return pick;
  const fin = await io.state();
  const done = items.map((_, i) => `${s.key}.${i + 1}`).filter((k) => has(fin, k) === 'done');
  if (c.first ? !done.length : done.length < items.length) return { k: 'waiting' };
  for (const g of c.gather) {
    const r = await io.fb(['gather', io.runId, g.out, s.key, g.tpl]);
    if (r.code !== 0) return halt(io, s.key, lastLine(r.stderr) || `Could not merge ${g.out}.`);
  }
  await step(io, s.key, 'done');
  return DONE;
}
