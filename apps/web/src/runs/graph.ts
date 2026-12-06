import { shownName } from '@flowbench/core';
/**
 * From `fb.sh` keys to the blocks of the run's workflow (design-2 §4.3). Pure: the run page draws
 * the version's graph with these states, the summary line counts them, and the selected-block
 * detail lists their rows.
 *
 * - `<wf>.<step>` is block `<step>` of workflow `<wf>`;
 * - `<wf>.<step>.<n>` is item n of that block (fan-out, for-each);
 * - a `workflow` block gathers every row of its sub-workflow (and the ones nested in it);
 * - a Trigger reads done once its workflow has started.
 * The first state that holds wins: needs-you, failed, rejected, blocked, running, done, skipped, idle.
 */
import type { Slug, Step, Workflow, WorkflowFile } from '@flowbench/schema';
import type { Lane, NeedsItem, RunView, StepRow } from './api';
import { lanesOf } from './activity';
import { itemsDone } from './copies';
import type { StateWord } from './words';
import { BLOCK_STATE, between } from './words';

export type BlockState = 'idle' | 'running' | 'needs-you' | 'done' | 'failed' | 'rejected' | 'blocked' | 'skipped' | 'stopped' | 'abandoned';
export interface BlockRun {
  state: BlockState;
  rows: StepRow[];
  progress?: { done: number; total: number; of: 'items' | 'steps' | 'copies'; round?: number };
}

/** What a run carries since runs belong to a project (design-2 §4.1); absent on older records. */
export type RunWithVersion = RunView & { project?: string; workflowId?: string; version?: number; harnessHash?: string };
/** A step row with the files its step writes (design-2 §4.1 `StepRow.outputs`). */
export type RowWithOutputs = StepRow & { outputs?: string[] };

const isOpen = (i: NeedsItem): boolean => !i.answered && !i.expired;

/** The run's last sign of life: its end, else the latest time any step or lane shows. */
function lastSign(run: Pick<RunView, 'steps' | 'lanes'> & { endedAt?: string }): string | undefined {
  if (run.endedAt) return run.endedAt;
  const ts = [...run.steps.flatMap((r) => [r.startedAt, r.endedAt]), ...(run.lanes ?? []).flatMap((l) => [l.startedAt, l.endedAt, l.seenAt])].filter((t): t is string => !!t);
  return ts.length ? ts.reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a)) : undefined;
}

/**
 * A run that no longer works (stopped, failed, abandoned) leaves steps that the engine still calls
 * started. They read "Stopped during this step" with the time they ran, not "Running" with a
 * timer that keeps counting. A stopped run can go on, so a step with an open wait there still
 * needs you; a run that ended (failed, abandoned) waits on nobody, so its waits are dropped too
 * (records folded before the view dropped them itself). In an abandoned run every step it left
 * unfinished (under way, waiting or halted) reads "Abandoned during this step". Pure; the same
 * run back when it is running or waits on you.
 */
export function settle<T extends Pick<RunView, 'state' | 'steps' | 'lanes'> & { endedAt?: string }>(run: T): T {
  if (run.state === 'running' || run.state === 'needs-you' || run.state === 'done') return run;
  const ended = run.state === 'failed' || run.state === 'abandoned';
  const abandoned = run.state === 'abandoned';
  const left = (r: StepRow): boolean => (r.status === 'start' && (ended || !r.waiting)) || (abandoned && r.status === 'blocked');
  if (!run.steps.some((r) => left(r) || (ended && r.waiting))) return run;
  const at = lastSign(run);
  const unwait = ({ waiting: _waiting, ...r }: StepRow): StepRow => r;
  return {
    ...run,
    steps: run.steps.map((r) => {
      if (!left(r)) return ended && r.waiting ? unwait(r) : r;
      const end = r.endedAt ?? (at && r.startedAt && Date.parse(at) >= Date.parse(r.startedAt) ? at : undefined);
      return { ...(ended ? unwait(r) : r), stopped: true as const, ...(abandoned ? { abandoned: true as const } : {}), ...(end ? { endedAt: end } : {}) };
    }),
  };
}
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const workflowOf = (doc: WorkflowFile, id: Slug): Workflow | undefined => doc.workflows.find((w) => w.id === id);

/** A sub-workflow and every workflow nested in it (cycle-safe). */
export function nestedIds(doc: WorkflowFile, id: Slug, seen = new Set<Slug>()): Set<Slug> {
  if (seen.has(id)) return seen;
  seen.add(id);
  for (const s of workflowOf(doc, id)?.steps ?? []) if (s.kind === 'workflow') nestedIds(doc, s.workflow, seen);
  return seen;
}

/** Rows that a later start went past: a loop went back and the work goes on (nested blocks only). */
function current(rows: StepRow[]): StepRow[] {
  const latest = rows.reduce((m, r) => Math.max(m, r.startedAt ? Date.parse(r.startedAt) : 0), 0);
  return rows.filter((r) => !(r.status === 'failed' || r.status === 'rejected' || r.status === 'blocked') || !r.endedAt || Date.parse(r.endedAt) >= latest);
}

export function blockStates(doc: WorkflowFile, workflowId: Slug, run: Pick<RunView, 'steps' | 'items' | 'copies'>): Map<Slug, BlockRun> {
  const out = new Map<Slug, BlockRun>();
  const wf = workflowOf(doc, workflowId);
  if (!wf) return out;
  const open = run.items.filter(isOpen);
  const started = run.steps.some((r) => r.key.startsWith(`${workflowId}.`) && r.status);
  for (const s of wf.steps) {
    const own = `${workflowId}.${s.id}`;
    const ownRow = run.steps.find((r) => r.key === own);
    const itemRe = new RegExp(`^${esc(own)}\\.\\d+$`);
    const items = run.steps.filter((r) => itemRe.test(r.key));
    const subs = s.kind === 'workflow' ? nestedIds(doc, s.workflow) : new Set<Slug>();
    const inside = (key: string) => key.startsWith(`${own}.`) || [...subs].some((w) => key.startsWith(`${w}.`));
    const inner = s.kind === 'workflow' ? run.steps.filter((r) => r.key !== own && !itemRe.test(r.key) && inside(r.key)) : [];
    const rows = [...(ownRow ? [ownRow] : []), ...items, ...inner];
    const judged = [...(ownRow ? [ownRow] : []), ...items, ...current(inner)];
    const has = (st: StepRow['status']) => judged.some((r) => r.status === st);

    let progress: BlockRun['progress'];
    const set = s.kind === 'workflow' ? run.copies?.find((c) => c.key === own) : undefined;
    const copies = set?.passes.at(-1)?.copies;
    if (set && copies?.length) {
      // A block that runs a copy per item counts its items, each by its latest copy, over every
      // round: "5 of 5 done" after round 2 redid two of five, never round 2's own "2 of 2".
      const n = set.passes.at(-1)!.n;
      progress = { ...itemsDone(set), of: 'copies', ...(set.passes.length > 1 ? { round: n } : {}) };
    } else if (s.kind === 'workflow') {
      const sub = workflowOf(doc, s.workflow);
      const counted = (sub?.steps ?? []).filter((x) => x.kind !== 'trigger');
      if (counted.length) progress = { done: counted.filter((x) => run.steps.find((r) => r.key === `${s.workflow}.${x.id}`)?.status === 'done').length, total: counted.length, of: 'steps' };
    } else {
      const dispatch = wf.connections.find((c) => c.kind === 'dispatch' && c.to.step === s.id);
      const fan = dispatch && (dispatch.forEach || (dispatch.fanOut ?? 1) > 1) ? (dispatch.fanOut ?? 0) : 0;
      const total = Math.max(items.length, fan);
      if (total && (items.length || fan > 1)) progress = { done: items.filter((r) => r.status === 'done').length, total, of: 'items' };
    }

    const nestedEnd = s.kind === 'workflow' && (workflowOf(doc, s.workflow)?.steps ?? []).some((x) => x.kind === 'end' && run.steps.find((r) => r.key === `${s.workflow}.${x.id}`)?.status === 'done');
    const triggerDone = s.kind === 'trigger' && (s.on !== 'called' || started);
    const state: BlockState =
      open.some((i) => i.key && (i.key === own || inside(i.key))) || rows.some((r) => r.waiting)
        ? 'needs-you'
        : rows.some((r) => r.abandoned)
          ? 'abandoned'
        : has('failed')
          ? 'failed'
          : has('rejected')
            ? 'rejected'
            : has('blocked')
              ? 'blocked'
              : rows.some((r) => r.status === 'start' && !r.stopped)
                ? 'running'
                : rows.some((r) => r.stopped)
                  ? 'stopped'
                : ownRow?.status === 'done' || (items.length > 0 && items.every((r) => r.status === 'done')) || nestedEnd || triggerDone
                  ? 'done'
                  : ownRow?.status === 'skip'
                    ? 'skipped'
                    : 'idle';
    out.set(s.id, { state, rows, ...(progress ? { progress } : {}) });
  }
  return out;
}

/** "2 of 4" items, "3 of 5 steps", "1 of 3 done" copies. */
export const progressWord = (p: NonNullable<BlockRun['progress']>): string => `${p.done} of ${p.total}${p.of === 'steps' ? ' steps' : p.of === 'copies' ? ' done' : ''}`;

export const blockWord = (b: BlockRun | undefined): StateWord => BLOCK_STATE[b?.state ?? 'idle'];

/** Where a block first shows in the run's steps (the server lists them in stage order). */
const firstAt = (b: BlockRun, run: Pick<RunView, 'steps'>): number => {
  const i = b.rows.length ? run.steps.indexOf(b.rows[0]!) : -1;
  return i < 0 ? Number.MAX_SAFE_INTEGER : i;
};

/** The blocks in stage order (the run's step order, then the workflow's for blocks with no rows). */
export function inStageOrder(wf: Workflow, states: Map<Slug, BlockRun>, run: Pick<RunView, 'steps'>): Step[] {
  const pos = new Map(wf.steps.map((s, i) => [s.id, i]));
  return [...wf.steps].sort((a, b) => {
    const x = states.get(a.id);
    const y = states.get(b.id);
    return (x ? firstAt(x, run) : Infinity) - (y ? firstAt(y, run) : Infinity) || pos.get(a.id)! - pos.get(b.id)!;
  });
}

/** The run's one pulse: the first running block in stage order. */
export function pulseOf(wf: Workflow, states: Map<Slug, BlockRun>, run: Pick<RunView, 'steps'>): Slug | undefined {
  return inStageOrder(wf, states, run).find((s) => states.get(s.id)?.state === 'running')?.id;
}

const endOf = (b: BlockRun): number => b.rows.reduce((m, r) => Math.max(m, r.endedAt ? Date.parse(r.endedAt) : 0), 0);

/** What opens selected: the block that needs you, else the running one, else the last finished. */
export function defaultPick(wf: Workflow, states: Map<Slug, BlockRun>, run: Pick<RunView, 'steps'>): Slug | undefined {
  const order = inStageOrder(wf, states, run);
  const by = (st: BlockState) => order.find((s) => states.get(s.id)?.state === st)?.id;
  const finished = order
    .filter((s) => s.kind !== 'trigger' && ['done', 'failed', 'rejected', 'blocked', 'stopped', 'abandoned'].includes(states.get(s.id)?.state ?? ''))
    .sort((a, b) => endOf(states.get(b.id)!) - endOf(states.get(a.id)!));
  return by('needs-you') ?? by('running') ?? by('abandoned') ?? by('stopped') ?? finished[0]?.id ?? order.find((s) => states.get(s.id)?.state === 'done')?.id;
}

/** The step list's row keys → the block of the run's workflow that holds them. */
export function blockOfKey(states: Map<Slug, BlockRun>): Map<string, Slug> {
  const m = new Map<string, Slug>();
  for (const [id, b] of states) for (const r of b.rows) if (!m.has(r.key)) m.set(r.key, id);
  return m;
}

export interface SummaryPart {
  state: BlockState;
  text: string;
}

/** The line under the graph: "4 done · Implement running · 3 not started" (each with its glyph). */
export function summaryParts(wf: Workflow, states: Map<Slug, BlockRun>, run: Pick<RunView, 'steps'>): SummaryPart[] {
  const order = inStageOrder(wf, states, run).filter((s) => s.kind !== 'trigger');
  const of = (st: BlockState) => order.filter((s) => states.get(s.id)?.state === st);
  const named = (st: BlockState, verb: string): SummaryPart[] => {
    const list = of(st);
    return list.length
      ? [
          {
            state: st,
            text: `${list.map((s) => shownName(s)).join(', ')} ${verb}`,
          },
        ]
      : [];
  };
  const counted = (st: BlockState, word: string): SummaryPart[] => {
    const n = of(st).length;
    return n ? [{ state: st, text: `${n} ${word}` }] : [];
  };
  return [
    ...counted('done', 'done'),
    ...named('needs-you', of('needs-you').length > 1 ? 'need you' : 'needs you'),
    ...named('running', 'running'),
    ...named('failed', 'failed'),
    ...named('rejected', 'rejected'),
    ...named('blocked', 'blocked'),
    ...named('stopped', 'stopped during the step'),
    ...named('abandoned', 'abandoned during the step'),
    ...counted('skipped', 'skipped'),
    ...counted('idle', 'not started'),
  ];
}

/** The badge text of a block for the graph: its progress, once it has started. */
export const badgeOf = (b: BlockRun): string | undefined => (b.progress && b.state !== 'idle' ? `${progressWord(b.progress)}${b.progress.round ? ` · round ${b.progress.round}` : ''}` : undefined);

/** The step's time: "running 3 min" while it runs ("waiting" while it needs you), else how long it took. */
export function stepTime(s: StepRow, now: number): string {
  if (!s.startedAt) return '';
  if (s.stopped) return s.endedAt ? `ran ${between(s.startedAt, s.endedAt, now)}` : '';
  if (s.waiting && !s.endedAt) return `waiting ${between(s.startedAt, undefined, now)}`;
  if (s.status === 'start') return `running ${between(s.startedAt, undefined, now)}`;
  return s.endedAt ? between(s.startedAt, s.endedAt, now) : '';
}

/** A block's time: from its first start to its last end, or "running 3 min" while it goes on. */
export function blockTime(b: BlockRun, now: number): string {
  const starts = b.rows.filter((r) => r.startedAt).map((r) => Date.parse(r.startedAt!));
  if (!starts.length) return '';
  const from = new Date(Math.min(...starts)).toISOString();
  if (b.state === 'needs-you') return `waiting ${between(b.rows.find((r) => r.waiting)?.startedAt ?? from, undefined, now)}`;
  if (b.state === 'running') return `running ${between(from, undefined, now)}`;
  if (b.state === 'stopped' || b.state === 'abandoned') {
    const ends = b.rows.filter((r) => r.endedAt).map((r) => Date.parse(r.endedAt!));
    return ends.length ? `ran ${between(from, Math.max(...ends), now)}` : '';
  }
  const ends = b.rows.filter((r) => r.endedAt).map((r) => Date.parse(r.endedAt!));
  return ends.length ? between(from, Math.max(...ends), now) : '';
}

/**
 * Whether these agents wait on you. An open question names its agent; an agent marked waiting counts
 * only when the app has no record of its question, since once you answered its mark can lag until
 * its next turn ("reply sent" meanwhile). `live` counts the others still at work.
 */
export function waitOf(run: Pick<RunView, 'items'> & { state?: RunView['state'] }, lanes: Array<Pick<Lane, 'id' | 'state' | 'seenAt'>>): { asks: boolean; since?: string; replied: boolean; live: number } {
  // A run that ended waits on nobody: its open questions expired, its marks stay as they were.
  if (run.state && run.state !== 'running' && run.state !== 'needs-you') return { asks: false, replied: false, live: 0 };
  const ids = new Set(lanes.map((l) => l.id));
  const qs = run.items.filter((i) => i.kind === 'question' && !!i.lane && ids.has(i.lane));
  const open = qs.filter((i) => !i.answered && !i.expired);
  const asked = new Set(open.map((i) => i.lane!));
  const known = new Set(qs.map((i) => i.lane!));
  // Its latest question, answered by you: the reply is on its way.
  const latest = (id: string) => qs.filter((i) => i.lane === id).sort((a, b) => a.since.localeCompare(b.since)).at(-1);
  const marked = lanes.filter((l) => l.state === 'waiting' && !known.has(l.id));
  const replied = lanes.some((l) => l.state === 'waiting' && !asked.has(l.id) && !!latest(l.id)?.answered);
  const since = [...open.map((i) => i.since), ...marked.map((l) => l.seenAt).filter((x): x is string => !!x)].sort()[0];
  const waiting = new Set([...asked, ...marked.map((l) => l.id)]);
  const live = lanes.filter((l) => l.state === 'running' && !waiting.has(l.id)).length;
  return { asks: waiting.size > 0, ...(since ? { since } : {}), replied: replied && !waiting.size, live };
}

/**
 * A step whose agent asked you something waits on you, not on its work: "needs you · waiting 7 min",
 * from the open question (else from when the agent last spoke), with "· 1 live" when another agent
 * of it still works. "reply sent" once you answered, until the agent picks it up. Undefined otherwise,
 * and always once the run has ended.
 */
export function askTime(run: Pick<RunView, 'items'> & { state?: RunView['state'] }, lanes: Array<Pick<Lane, 'id' | 'state' | 'seenAt'>>, now: number): string | undefined {
  const w = waitOf(run, lanes);
  const live = w.live ? ` · ${w.live} live` : '';
  if (w.replied) return `${REPLY_SENT}${live}`;
  if (!w.asks) return undefined;
  return `${w.since ? `needs you · waiting ${between(w.since, undefined, now)}` : 'needs you'}${live}`;
}

const REPLY_SENT = 'reply sent';
/** The words say the agent waits on you (not "reply sent"). */
export const asksYou = (t: string | undefined): boolean => !!t && !t.startsWith(REPLY_SENT);

/** Every agent of a block, the ones of its nested workflows too. */
export function blockLanes(doc: WorkflowFile, wf: Workflow, id: Slug, run: Pick<RunView, 'lanes'>): Lane[] {
  const step = wf.steps.find((s) => s.id === id);
  const own = lanesOf(run.lanes, `${wf.id}.${id}`);
  if (step?.kind !== 'workflow') return own;
  const subs = nestedIds(doc, step.workflow);
  return [...own, ...(run.lanes ?? []).filter((l) => subs.has(l.key.split('.')[0]!) && !own.includes(l))];
}
