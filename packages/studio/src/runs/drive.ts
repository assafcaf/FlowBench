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
 *
 * No words of its own (docs/engine.md): an agent is sent its step's brief (the workflow's task,
 * files and done-when) and the person's words as typed, nothing else. How a turn ended comes from
 * the harness's stop reason and the step's files: done when every output was written during the
 * step and the checks that prove them pass; a question when it ended with one; otherwise the
 * person decides. The same for any ACP harness.
 */
import type { Need, PlanAgent, PlanGate, PlanItems, PlanLoop, PlanRoute, PlanScript, PlanStep, PlanWf, PlanWorkflow, RunPlan } from '@flowbench/core';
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

/** How an agent's turn ended, as its harness tells it: its words, its last message, the stop reason. */
export interface AgentEnd {
  text: string;
  /** What it said after its last tool call: its last message, whole. */
  last?: string;
  /** ACP's stop reason: end_turn, max_tokens, max_turn_requests, refusal, cancelled. */
  stopReason?: string;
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
  /** The first message of a new session: the step's brief, filled in (and the item, a loop's feedback, the person's note). */
  prompt: string;
  /** The item's line, when it works on one. */
  item?: string;
  /** Its own git worktree, when its agent works in one (else the run checkout). */
  cwd?: string;
  /** A new try (a loop sent the run back): a fresh session, never the earlier one's. */
  fresh: boolean;
  /** What to tell an existing session: the person's words as typed, or a check's own output. */
  say?: string;
  /** Kinds of outside tool the step needs: the app gives its session the servers the repo picked. */
  needs?: Need[];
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
  /** Write a run file (a copy's item list). */
  write(path: string, text: string): void;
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
  /** `<copies key>.<n>|<copy>`: resolves once the person presses Retry on a halt of that copy (its state is reset by then). */
  retried(key: string): Promise<true>;
  /** Stop waiting for an answer at this key (the walk ends; the card stays open). */
  unwait(key: string): void;
  /** Remember why a halt happened, for Retry. */
  /** `redo`: instances whose work Retry does again from the run branch as it is then (a merge conflict). */
  halted(key: string, why: { loop?: PlanLoop; inst?: string; redo?: string[] }): void;
  /** A line in the run's own voice. */
  notice(text: string): void;
  /** The branch an instance worked on (its worktree's, else the log's). */
  branchOf(key: string): string | undefined;
  /** The run checkout as the run ends: commits on its branch since the run began, files left uncommitted. */
  workState(): { commits?: number; dirty: number };
  /** Record the branch an instance worked on. */
  setBranch(key: string, branch: string): void;
  /** The run folder, as an agent reaches it (absolute in the app): `.work/runs/<run>` in a brief becomes this. */
  runFiles: string;
  /** An instance starts afresh, where it works (its worktree made): its outputs as they are now; only a change from this counts as written. */
  begin(key: string, paths: string[]): void;
  /** The outputs (filled paths) an instance has not written (changed) since it began. `kept`: a
   *  file there from an earlier try counts too (a try a loop sent back may find nothing to change). */
  missing(key: string, paths: string[], kept?: boolean): string[];
  /** The folder an instance works in (its worktree), if it has its own. */
  cwdOf(key: string): string | undefined;
  /** Commit what an instance left in its worktree; the branch it is on. */
  commit(key: string, message: string): string | undefined;
  /** How an instance's lane ends: done, or failed (a halt). */
  settle(key: string, state: 'done' | 'failed', result: string): void;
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

/**
 * Whether a message ends by asking the person something: its last paragraph ends with "?", or it
 * ends with a list of choices under a line that does. Plain parsing; the card shows the whole
 * message either way, so a wrong guess costs nothing.
 */
export function endsWithQuestion(text: string | undefined): boolean {
  const blocks = (text ?? '').trim().split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
  const last = blocks.at(-1);
  if (!last) return false;
  const q = (l: string | undefined) => !!l && /\?$/.test(l.trim().replace(/[*_`)\]"'”’]+$/, ''));
  const lines = last.split(/\r?\n/);
  if (q(lines.at(-1))) return true;
  const isItem = (l: string) => /^\s*([-*•]|\d+[.)]|[A-Za-z][.)])\s+/.test(l);
  if (lines.every(isItem)) return q(blocks.at(-2)?.split(/\r?\n/).at(-1));
  const head = lines.findIndex(isItem);
  return head > 0 && lines.slice(head).every((l) => isItem(l) || /^\s{2,}\S/.test(l)) && q(lines[head - 1]);
}

/**
 * Whether a turn that left its outputs unwritten was asking the person something: it ends with a
 * question, or one of its last paragraphs holds one (a closing line after the choices, "Once you
 * pick one, I'll…"). Then its message is the question as is; otherwise the card says what is missing.
 */
export function asksSomething(text: string | undefined): boolean {
  if (endsWithQuestion(text)) return true;
  const blocks = (text ?? '').trim().split(/\n\s*\n/).slice(-3);
  // a sentence that ends in "?", at a line's end or before the next sentence ("…use? Once you answer, I'll…")
  return blocks.some((b) => b.split(/\r?\n/).some((l) => /\?[*_`)\]"'”’]*(\s|$)/.test(l.trim())));
}

/** Why a turn that ended on its own did not end its work (ACP stop reasons other than end_turn). */
export const STOP_WORDS: Record<string, string> = {
  refusal: 'declined to go on',
  max_tokens: 'ran out of room for its answer',
  max_turn_requests: 'reached its limit of turns',
};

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

/** fb.sh's own lines about a script (`VERDICT FAIL <key> exit=1`, `SCRIPT OK …`): the engine reads them; nobody else is shown them. */
const ENGINE_LINE = /^(VERDICT (PASS|FAIL)|SCRIPT (OK|FAILED)) \S+|^(CHECK|SCRIPT) \S+ started\b/;
const lastLines = (t: string, n = 3) => t.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !ENGINE_LINE.test(l)).slice(-n).join(' ').slice(0, 400);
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

/** The loop that sent the run back to a key, if one did. */
async function retryFor(io: DriveIO, key: string): Promise<string | undefined> {
  const st = await io.state();
  for (const r of st.retries) {
    const t = io.loopTarget(r.loop);
    if (t && (t === key || key.startsWith(`${t}.`))) return r.loop;
  }
  return undefined;
}

/** What a loop kept for the try it sent back: a reviewer's words or a failed check's report, as written. */
async function feedbackOf(io: DriveIO, loop: string | undefined): Promise<string> {
  if (!loop) return '';
  const r = await io.fb(['feedback', io.runId, loop]);
  return r.code === 0 ? r.stdout.trim() : '';
}

/**
 * A copy of a nested workflow (docs/runs-copies.md): its id (`3`, `3-2` for a copy a copy
 * starts) and, for a copy per item, that item. The copy is the workflow run for its item: its
 * keys carry its id (`<wf>.<copy>.<step>`), its files sit in its own folder (`copies/<copy>/`),
 * a list it reads that is its parent's item list holds only its item, and its agents are told
 * the item the way an item step's are.
 */
export interface Scope {
  copy: string;
  /** `list`: the parent's item list; `own`: the copy's own list, holding only its item. */
  item?: { list: string; own: string; n: number; line: string };
}

/**
 * A workflow of the plan as one copy runs it: `{copy}` filled, every state key of a workflow
 * given the copy id after its workflow id. A copies block's own copy-in targets keep `{copy}`:
 * they name its copies' folders, filled per copy.
 */
export function scoped(plan: RunPlan, wf: PlanWf, copy: string): PlanWf {
  const ids = new Set(Object.keys(plan.workflows));
  const str = (t: string): string => {
    const m = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_.-]+)$/.exec(t);
    if (m && ids.has(m[1]!)) return `${m[1]}.${copy}.${m[2]}`;
    return t.split('{copy}').join(copy);
  };
  const map = (v: unknown, keepCopy = false): unknown => {
    if (typeof v === 'string') return keepCopy ? v : str(v);
    if (Array.isArray(v)) return v.map((x) => map(x, keepCopy));
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      const copies = o.kind === 'workflow' && !!o.copies;
      return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, copies && k === 'copyIn' ? (x as Array<{ from: string; to: string }>).map((c) => ({ from: str(c.from), to: c.to })) : map(x, keepCopy)]));
    }
    return v;
  };
  // ids, stage lists and names are not keys: only the steps are mapped
  return { ...wf, steps: Object.fromEntries(Object.entries(wf.steps).map(([id, s]) => [id, map(s) as PlanStep])) };
}

/** Walk one workflow's stages in order; `scope`: as one copy of it (or of the copy it runs in). */
async function walk(io: DriveIO, pause: Pause, wfId: string, retry: string | undefined, from: number | undefined, scope?: Scope): Promise<Outcome> {
  const plain = io.plan.workflows[wfId];
  const wf = plain && scope ? scoped(io.plan, plain, scope.copy) : plain;
  if (!wf) {
    io.notice(`The workflow ${wfId} is not in this run's plan.`);
    return { k: 'halted' };
  }
  for (let i = from ?? 1; i < wf.stages.length; i++) {
    if (io.signal.aborted) return { k: 'stopped' };
    const ids = wf.stages[i]!.filter((id) => wf.steps[id]?.kind !== 'trigger');
    const outs = await fork(
      pause,
      ids.map((id) => () => runStep(io, pause, wf, wf.steps[id]!, retry, scope)),
    );
    const pick = pickOutcome(outs);
    if (pick.k === 'done') continue;
    if (pick.k === 'jump') {
      const target = wf.steps[pick.to];
      if (!target) return { k: 'halted' };
      const o = await runStep(io, pause, wf, target, retry, scope);
      if (o.k !== 'done') return o;
      const at = wf.stages.findIndex((s) => s.includes(pick.to));
      return walk(io, pause, wfId, retry, at > 0 ? at + 1 : 1, scope);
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

async function runStep(io: DriveIO, pause: Pause, wf: PlanWf, s: PlanStep, retry: string | undefined, scope?: Scope): Promise<Outcome> {
  switch (s.kind) {
    case 'trigger':
      return DONE;
    case 'agent':
      return agentStep(io, pause, wf, s, retry, scope);
    case 'script':
    case 'check':
      return scriptStep(io, s);
    case 'gate':
      return gateStep(io, pause, s);
    case 'workflow':
      return workflowStep(io, pause, s, retry, scope);
    case 'end': {
      const st = await io.state();
      if (has(st, s.key) === 'skip') return DONE;
      if (has(st, s.key) !== 'done') await step(io, s.key, 'done');
      if (wf.id === io.workflow) {
        // what the repository really holds now, never a guess
        const w = io.workState();
        const left = w.dirty ? `${w.dirty} changed file${w.dirty === 1 ? ' is' : 's are'} left uncommitted in the run's checkout` : '';
        const br = !st.branch
          ? left ? ` ${left}.` : ''
          : w.commits
            ? ` Its work is on the branch ${st.branch} (${w.commits} commit${w.commits === 1 ? '' : 's'})${left ? `; ${left}` : ''}.`
            : w.commits === 0
              ? ` Nothing was committed on the branch ${st.branch}${left ? `; ${left}` : ''}.`
              : ` Its branch is ${st.branch}${left ? `; ${left}` : ''}.`;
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

async function halt(io: DriveIO, key: string, reason: string, why: { loop?: PlanLoop; inst?: string; redo?: string[] } = {}): Promise<Outcome> {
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
    if (loop.exhausted === 'halt') return halt(io, haltKey, `Sent back ${loop.max === 1 ? 'once' : loop.max === 2 ? 'twice' : `${loop.max} times`}; no tries left`, { loop });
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
    // the script runs in the run's worktree; run files are in the main checkout: it gets them where they are
    const args = [s.kind, io.runId, s.key, ...(s.timeout ? ['--timeout', String(s.timeout)] : []), ...(s.stdout ? ['--stdout', at(s.stdout)] : []), s.script, ...s.args.map((x) => atRunFiles(io, at(x)))];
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

/** An instance's place among the `max` that may work at once: given up while it waits on the person (a halt's Retry), taken again after. */
export interface Slot {
  give(): void;
  /** False when the walk ends meanwhile (everything else waits too). */
  take(): Promise<boolean>;
  /** Whether taking a place now has to wait for one. */
  full(): boolean;
}

/** Run instances with at most `max` at once, in order; `first`: start no more after the first DONE. */
async function pool<T>(pause: Pause, n: number, max: number, run: (i: number, slot: Slot) => Promise<T>, stopAfter?: (t: T) => boolean): Promise<T[]> {
  const out: T[] = [];
  if (!n) return out;
  let free = Math.max(1, Math.min(max, n));
  let stop = false;
  const queue: Array<() => void> = [];
  // waiting for a place counts as idle: when every instance waits, the walk ends
  const acquire = async (): Promise<boolean> => {
    if (free > 0) return free--, true;
    let go!: () => void;
    const p = new Promise<true>((r) => queue.push((go = () => r(true))));
    const got = await pause.wait(p, () => {
      const i = queue.indexOf(go);
      if (i >= 0) queue.splice(i, 1);
    });
    return got === true;
  };
  const release = () => {
    const q = queue.shift();
    if (q) q();
    else free++;
  };
  const task = (i: number) => async () => {
    let held = false;
    const slot: Slot = {
      give: () => {
        if (!held) return;
        held = false;
        release();
      },
      take: async () => held || (held = await acquire()),
      full: () => !held && free === 0,
    };
    if (!(await slot.take())) return;
    try {
      if (stop) return;
      const t = await run(i, slot);
      out[i] = t;
      if (stopAfter?.(t)) stop = true;
    } finally {
      slot.give();
    }
  };
  await fork(pause, Array.from({ length: n }, (_, i) => task(i)));
  return out;
}

/** The items of a list, numbered; in a copy per item, its parent's item list holds only that item. */
function readItems(io: DriveIO, items: PlanItems, scope?: Scope): Array<{ n: number; line: string }> | undefined {
  const list = fill(items.list, io.runId);
  if (scope?.item && scope.item.list === list) return [{ n: scope.item.n, line: scope.item.line }];
  const text = io.read(list);
  return text === undefined ? undefined : itemsIn(text, items.match).map((line, i) => ({ n: i + 1, line }));
}

async function agentStep(io: DriveIO, pause: Pause, wf: PlanWf, s: PlanAgent, retry: string | undefined, scope?: Scope): Promise<Outcome> {
  const st = await io.state();
  const status = has(st, s.key);
  if (isOver(status)) return DONE;
  if (status === 'blocked') return { k: 'halted' };
  // a step another agent step dispatches (s.startedBy) runs here too, after that step: the engine
  // starts every agent itself, so no agent is told how to start another
  if (status !== 'start') await step(io, s.key, 'start');
  if (s.commit) {
    const c = await io.fb(['commit', io.runId, `${wf.id}: before ${s.name}`]);
    if (c.code !== 0) return halt(io, s.key, lastLine(c.stderr) || 'Could not commit the run checkout.');
  }
  const ownRetry = retry ?? (await retryFor(io, s.key));
  if (!s.items) {
    const brief = await briefFor(io, s);
    if (typeof brief !== 'string') return halt(io, s.key, brief.missing);
    // in a copy per item, the item is its agents' input, said the way an item step's is; where the
    // brief names the parent's whole list, it names the copy's own (its item alone)
    const it = scope?.item;
    const text = it ? `${brief.split(atRunFiles(io, it.list)).join(atRunFiles(io, it.own))}\n\nItem ${it.n}: ${it.line}` : brief;
    const o = await instance(io, pause, s, s.key, text, it?.line, ownRetry); // a copy's agent is told apart by its item
    if (o.k !== 'done') return o;
    if (s.worktree) return integrate(io, s, [s.key]);
    await step(io, s.key, 'done');
    return DONE;
  }
  const items = readItems(io, s.items, scope);
  const runItem = async ({ n, line }: { n: number; line: string }): Promise<Outcome> => {
    const key = `${s.key}.${n}`;
    const r = ownRetry ?? (await retryFor(io, key));
    const brief = await briefFor(io, s, n);
    if (typeof brief !== 'string') return halt(io, s.key, brief.missing, { inst: key });
    return instance(io, pause, s, key, `${brief}\n\nItem ${n}: ${line}`, line, r, n);
  };
  if (!items) return halt(io, s.key, `The list ${fill(s.items.list, io.runId)} is not there.`);
  if (!items.length) return halt(io, s.key, `The list ${fill(s.items.list, io.runId)} has no items.`);
  const now = await io.state();
  const todo = items.filter((x) => !isOver(has(now, `${s.key}.${x.n}`)));
  const outs = await pool(
    pause,
    todo.length,
    s.items.max,
    async (i) => runItem(todo[i]!),

    (o) => s.items!.first && o.k === 'done',
  );
  const pick = pickOutcome(outs.filter(Boolean));
  if (pick.k !== 'done') return pick;
  const fin = await io.state();
  const done = items.map((x) => `${s.key}.${x.n}`).filter((k) => has(fin, k) === 'done');
  if (s.items.first ? !done.length : done.length < items.length) return { k: 'waiting' };
  if (s.worktree) return integrate(io, s, done);
  await step(io, s.key, 'done');
  return DONE;
}

/** A step's brief with the run's values in: `{run}`, `{item}`, its repository values (`{param:…}`), run paths as the agent reaches them. */
async function briefFor(io: DriveIO, s: PlanAgent, item?: number): Promise<string | { missing: string }> {
  let text = fill(s.brief.text, io.runId, item);
  for (const p of s.brief.params) {
    const r = await io.fb(['config', p.name]);
    const v = r.code === 0 ? r.stdout.trim() : '';
    if (!v && !p.optional) return { missing: lastLine(r.stderr) || `${p.name} is not set for this repository (.flowbench/config.env).` };
    text = text.split(`{param:${p.name}}`).join(v);
  }
  return atRunFiles(io, text);
}

/** Run paths (`.work/runs/<run>/…`) where the agent reaches them. */
const atRunFiles = (io: DriveIO, text: string): string => text.split(`.work/runs/${io.runId}/`).join(`${io.runFiles}/`).split(`.work/runs/${io.runId}\``).join(`${io.runFiles}\``);

/** How often a failed output check goes back to the agent (its own output, as is) before the step halts. */
export const CHECK_TRIES = 2;

/** How often an agent may ask the very same question in a row (answered each time) before its step halts. */
export const SAME_ASKS = 3;

/**
 * One agent instance until its work is done: a new session with its brief, or its session
 * continued (after an answer, a Retry, a restart). Nothing of the engine's reaches it: only the
 * brief, the person's words as typed, a loop's feedback and a check's output as they were written.
 *
 * A turn that ends (`end_turn`) with every output written and every check passed is done. One
 * that ends with outputs missing goes to the person: as its question when it asked one, else as
 * "it ended without writing …"; their reply goes into the same session. One that wrote them but
 * ends on a question goes to the person too when its step may ask (`canAsk`). A refusal, a turn limit
 * or a harness error halts the step. A single step's done is recorded by its step; an item's here
 * (with its branch, for integrate).
 */
async function instance(io: DriveIO, pause: Pause, s: PlanAgent, key: string, prompt: string, item: string | undefined, loop: string | undefined, n?: number): Promise<Outcome> {
  const st = await io.state();
  const status = has(st, key);
  if (isOver(status)) return DONE;
  if (key !== s.key && status !== 'start') await step(io, key, 'start', item);
  const who = item !== undefined && key !== s.key ? `${s.agent} · ${key.split('.').pop()}` : s.agent;
  /** Wait for the answer to the question on its card; undefined = the walk ends here. */
  // a copy's step says which copy (`<workflow>.<copy>.<step>`), so three copies' questions are told apart
  const parts = s.key.split('.');
  const name = parts.length > 2 ? `${s.name} (copy ${parts.slice(1, -1).join('.')})` : s.name;
  const answer = async (q: string): Promise<string | undefined> => pause.wait(io.ask(key, who, name, q), () => io.unwait(key));
  const outputs = (s.brief?.outputs ?? []).map((p) => fill(p, io.runId, n));
  const checks = s.brief?.checks ?? [];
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
  if (resume && say === undefined && note) say = note;
  // a session with nothing to be told (a restart mid-turn): a new one, from its brief; what it wrote stays
  let fresh = !resume || say === undefined;
  const feedback = fresh ? await feedbackOf(io, loop) : '';
  const first = [prompt, feedback, ...(note && fresh ? [note] : [])].filter(Boolean).join('\n\n');
  let wt: { dir: string; branch: string } | undefined;
  if (s.worktree && !resume) {
    try {
      wt = io.worktree(key);
    } catch (e) {
      return halt(io, s.key, (e as Error).message, { inst: key });
    }
  }
  // after the worktree: a checkout's files are not this try's work
  if (!resume) io.begin(key, outputs);
  /** A check runs where the agent worked, so it reads the files it wrote. */
  const at = s.worktree ? io.cwdOf(key) : undefined;
  const stop = async (why: string): Promise<Outcome> => {
    io.settle(key, 'failed', why);
    return halt(io, s.key, why, { inst: key });
  };
  let checked = 0;
  /** The person's answers that changed nothing: the same question back (`cause`: what it is
   *  about, its text unless given), again and again, halts. */
  let asked = '';
  let same = 0;
  const ask = async (q: string, cause = q, why = `${who} asked the same thing ${SAME_ASKS} times`): Promise<Outcome | undefined> => {
    same = cause === asked ? same + 1 : 0;
    asked = cause;
    if (same >= SAME_ASKS - 1) return stop(`${why}; it stops here so it does not go round in circles`);
    const a = await answer(q);
    if (a === undefined) return io.signal.aborted ? { k: 'stopped' } : { k: 'waiting' };
    say = a;
    return undefined;
  };
  for (;;) {
    if (io.signal.aborted) return { k: 'stopped' };
    const end = await io.agent({ key, step: s.name, agent: s.agent, prompt: first, ...(item !== undefined ? { item } : {}), ...(wt ? { cwd: wt.dir } : {}), fresh, ...(say !== undefined && !fresh ? { say } : {}), ...(s.needs?.length ? { needs: s.needs } : {}) });
    fresh = false;
    say = undefined;
    if (end.stopped) return { k: 'stopped' };
    if (end.stopReason && end.stopReason !== 'end_turn') return stop(`${who} ${STOP_WORDS[end.stopReason] ?? `stopped (${end.stopReason})`}`);
    if (end.error) return stop(end.error);
    const last = (end.last ?? end.text).trim();
    // a try a loop sent back keeps what it wrote before when it finds nothing to change
    const missing = io.missing(key, outputs, loop !== undefined && !asksSomething(last));
    if (missing.length) {
      const names = missing.map((p) => p.split('/').pop()).join(', ');
      // it asks: the question is the cause; it did not: what it left unwritten is, however it words the rest
      const o = asksSomething(last) ? await ask(last) : await ask(`${who} ended without writing ${names}.${last ? `\n\n${last}` : ''}`, `missing:${missing.join('\0')}`, `${who} ended ${SAME_ASKS} times without writing ${names}`);
      if (o) return o;
      continue;
    }
    // every output is there, but it asks the person something and its step may ask: their answer first
    if (s.canAsk && asksSomething(last)) {
      const o = await ask(last);
      if (o) return o;
      continue;
    }
    // every output is there: the checks that prove them, run here, never by the agent
    let failed: string | undefined;
    for (const c of checks) {
      const ck = `${key}.${c.name}`;
      const r = await io.fb(['script', io.runId, ck, c.script, ...c.args.map((x) => atRunFiles(io, fill(x, io.runId, n)))], undefined, { signal: io.signal, ...(at ? { cwd: at } : {}) });
      if (io.signal.aborted) return { k: 'stopped' };
      if (new RegExp(`^SCRIPT OK ${ck.replace(/\./g, '\\.')}`, 'm').test(r.stdout)) continue;
      // a check that could not run is the platform's problem, never the agent's to fix
      if (!/^SCRIPT FAILED /m.test(r.stdout)) return stop(lastLine(r.stderr) || lastLine(r.stdout) || `${c.script} could not run`);
      failed = `${(r.stdout + r.stderr).trim().split(/\r?\n/).filter((l) => !/^SCRIPT (OK|FAILED) /.test(l)).join('\n').trim().slice(-4000)}` || `${c.script} failed`;
      break;
    }
    if (failed !== undefined) {
      if (checked >= CHECK_TRIES) return stop(lastLines(failed));
      checked++;
      say = failed;
      continue;
    }
    const branch = s.worktree ? (io.commit(key, `${s.name}${n !== undefined ? ` · ${n}` : ''}`) ?? wt?.branch ?? io.branchOf(key)) : undefined;
    if (branch) io.setBranch(key, branch);
    io.settle(key, 'done', last);
    if (key !== s.key) await step(io, key, 'done', branch ? `branch=${branch}` : undefined);
    else await io.fb(['log', io.runId, `${s.me} done${branch ? ` branch=${branch}` : ''}`]);
    return DONE;
  }
}

/**
 * Merge the worktree branches of a step's instances into the run branch. A conflict is the
 * workflow's to avoid (work that touches the same lines): it halts, naming the files, and the
 * person decides; the engine never redoes work the workflow did not ask for.
 */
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
  if (!bad) return halt(io, s.key, lastLine(r.stderr) || line || 'Integrate failed.');
  // work merged since it began touches the same lines. The engine tells no agent how to merge:
  // Retry does that work again from the run branch as it is now (a person's own merge is kept)
  const k = branches.find((b) => b.branch === bad)?.key;
  const files = r.stdout.split('\n').flatMap((l) => (l.startsWith('conflict in ') ? [l.slice(12)] : []));
  const where = files.length ? ` in ${files.slice(0, 3).join(', ')}${files.length > 3 ? ` and ${files.length - 3} more` : ''}` : '';
  return halt(io, s.key, `${s.name}${k && k !== s.key ? ` · ${k.split('.').pop()}` : ''} conflicts with work merged since it began${where}. Retry does it again on the run branch as it is now; or merge ${bad} into the run branch yourself, then Retry.`, k ? { redo: [k] } : {});
}

/* ─────────── nested workflows ─────────── */

async function workflowStep(io: DriveIO, pause: Pause, s: PlanWorkflow, retry: string | undefined, scope?: Scope): Promise<Outcome> {
  const st = await io.state();
  const status = has(st, s.key);
  if (isOver(status)) return DONE;
  if (status === 'blocked') return { k: 'halted' };
  if (status !== 'start') await step(io, s.key, 'start');
  const ownRetry = retry ?? (await retryFor(io, s.key));
  if (s.copies) return copies(io, pause, s, s.copies, ownRetry, scope);
  for (const c of s.copyIn) io.copy(fill(c.from, io.runId), fill(c.to, io.runId));
  // a nested workflow run once inside a copy is part of that copy
  const o = await walk(io, pause, s.workflow, ownRetry, undefined, scope);
  if (o.k === 'done' || (o.k === 'end' && /^success$/i.test(o.result))) {
    await step(io, s.key, 'done');
    return DONE;
  }
  if (o.k === 'end') return halt(io, s.key, `${s.name} ended: ${o.result}`);
  return o;
}

/**
 * A workflow block run as copies (a dispatch connection runs it per item, or once as its own
 * instance): the engine walks each copy itself, at most `max` at once, as it walks any workflow.
 * No agent runs a copy and none is told how. Each copy is marked `<block key>.<n>` with its item;
 * when they are done, what each wrote in its folder is merged into the block's outputs.
 */
async function copies(io: DriveIO, pause: Pause, s: PlanWorkflow, c: NonNullable<PlanWorkflow['copies']>, retry: string | undefined, scope?: Scope): Promise<Outcome> {
  const items: Array<{ n: number; line?: string }> | undefined = c.items ? readItems(io, c.items, scope) : [{ n: 1 }];
  if (!items) return halt(io, s.key, `The list ${fill(c.items!.list, io.runId)} is not there.`);
  if (!items.length) return halt(io, s.key, `The list ${fill(c.items!.list, io.runId)} has no items.`);
  const list = c.items ? fill(c.items.list, io.runId) : undefined;
  const st = await io.state();
  const todo = items.filter((x) => !isOver(has(st, `${s.key}.${x.n}`)));
  const outs = await pool(
    pause,
    todo.length,
    c.max,
    async (i, slot): Promise<Outcome> => {
      const { n, line } = todo[i]!;
      const key = `${s.key}.${n}`;
      const now = await io.state();
      const status = has(now, key);
      if (status === 'blocked') return { k: 'halted' };
      if (status !== 'start') await step(io, key, 'start', line);
      const copy = scope ? `${scope.copy}-${n}` : String(n);
      // the copy's input: the item alone where the block's input is the item list
      for (const ci of s.copyIn) {
        const to = fill(ci.to.split('{copy}').join(copy), io.runId);
        if (line !== undefined && fill(ci.from, io.runId) === list) io.write(to, `${line}\n`);
        else io.copy(fill(ci.from, io.runId), to);
      }
      let item: Scope['item'];
      if (line !== undefined && list) {
        const own = `${fill(`.work/runs/{run}/copies/${copy}/`, io.runId)}${list.slice(list.lastIndexOf('/') + 1)}`;
        io.write(own, `${line}\n`);
        item = { list, own, n, line };
      }
      // a loop inside the copy goes round here, not through the whole run: the other copies go on.
      // A halt inside it waits for Retry while the others work, so the retried copy runs beside them.
      let o: Outcome = await walk(io, pause, s.workflow, retry, undefined, { copy, ...(item ? { item } : {}) });
      for (let k = 0; k < 100 && !io.signal.aborted; k++) {
        if (o.k === 'halted') {
          const at = `${key}|${copy}`;
          slot.give(); // a halted copy does not work: the next copy may start in its place
          if ((await pause.wait(io.retried(at), () => io.unwait(at))) === undefined) break;
          // retried: it works again once a place is free, as many at once as the workflow says
          if (slot.full()) io.notice(`${s.name} ${n} waits for a free place: ${c.max} work at once.`);
          if (!(await slot.take())) break;
        } else if (o.k !== 'again') break;
        o = await walk(io, pause, s.workflow, undefined, undefined, { copy, ...(item ? { item } : {}) });
      }
      if (o.k === 'done' || (o.k === 'end' && /^success$/i.test(o.result))) {
        await step(io, key, 'done');
        return DONE;
      }
      if (o.k === 'end') return halt(io, key, `${s.name} ${n} ended: ${o.result}`);
      return o;
    },
    (o) => c.first && o.k === 'done',
  );
  const pick = pickOutcome(outs.filter(Boolean));
  if (pick.k !== 'done') return pick;
  const fin = await io.state();
  const done = items.map((x) => `${s.key}.${x.n}`).filter((k) => has(fin, k) === 'done');
  if (c.first ? !done.length : done.length < items.length) return { k: 'waiting' };
  for (const g of c.gather) {
    const r = await io.fb(['gather', io.runId, g.out, s.key, g.tpl]);
    if (r.code !== 0) return halt(io, s.key, lastLine(r.stderr) || `Could not merge ${g.out}.`);
  }
  await step(io, s.key, 'done');
  return DONE;
}
