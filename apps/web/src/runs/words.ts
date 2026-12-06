/**
 * The one table of run and step state words (design §4): every state is a glyph + a word, the
 * same on the list, the run page, the steps and the sidebar. Plus the few time words runs use.
 */
import type { BadgeTone } from '../ui/Chip';
import type { IconName } from '../ui/icons';
import type { RunState, StepRow, StepStatus, Tokens } from './api';
import type { BlockState } from './graph';

export interface StateWord {
  icon: IconName;
  word: string;
  tone: BadgeTone;
}

export const RUN_STATE: Record<RunState, StateWord> = {
  running: { icon: 'running', word: 'Running', tone: 'running' },
  'needs-you': { icon: 'message', word: 'Needs you', tone: 'needs' },
  stopped: { icon: 'stop', word: 'Stopped', tone: 'neutral' },
  done: { icon: 'check', word: 'Done', tone: 'done' },
  failed: { icon: 'error', word: 'Failed', tone: 'failed' },
  cancelled: { icon: 'stop', word: 'Cancelled', tone: 'neutral' },
  abandoned: { icon: 'blocked', word: 'Abandoned', tone: 'neutral' },
};

/** Step statuses: the run table plus Skipped, Rejected and Blocked; absent = not started. */
export const STEP_STATUS: Record<StepStatus | 'none', StateWord> = {
  start: RUN_STATE.running,
  done: RUN_STATE.done,
  failed: RUN_STATE.failed,
  rejected: { icon: 'error', word: 'Rejected', tone: 'failed' },
  blocked: { icon: 'blocked', word: 'Blocked', tone: 'needs' },
  skip: { icon: 'idle', word: 'Skipped', tone: 'neutral' },
  none: { icon: 'idle', word: 'Not started', tone: 'neutral' },
};

/** A step that was under way when the run stopped, failed or was abandoned: no timer, no spinner. */
export const STOPPED_STEP: StateWord = { icon: 'stop', word: 'Stopped during this step', tone: 'neutral' };

/** A step that was under way or waiting when the run was given up (Abandon): it waits on nobody now. */
export const ABANDONED_STEP: StateWord = { icon: 'blocked', word: 'Abandoned during this step', tone: 'neutral' };

/** A block of the run's graph (design-2 §3): the step words, keyed by the block's state. */
export const BLOCK_STATE: Record<BlockState, StateWord> = {
  idle: STEP_STATUS.none,
  running: RUN_STATE.running,
  'needs-you': RUN_STATE['needs-you'],
  done: RUN_STATE.done,
  failed: RUN_STATE.failed,
  rejected: STEP_STATUS.rejected,
  blocked: STEP_STATUS.blocked,
  skipped: STEP_STATUS.skip,
  stopped: STOPPED_STEP,
  abandoned: ABANDONED_STEP,
};

/** A step with an open wait (a gate asking, a halt) needs you, whatever its status says. */
export const stepWord = (s: Pick<StepRow, 'status' | 'waiting' | 'stopped' | 'abandoned'>): StateWord => (s.waiting ? RUN_STATE['needs-you'] : s.abandoned ? ABANDONED_STEP : s.stopped ? STOPPED_STEP : STEP_STATUS[s.status ?? 'none']);

/** A run whose work is over: nothing more will happen without a new run. */
export const isFinished = (s: RunState): boolean => s === 'done' || s === 'failed' || s === 'cancelled' || s === 'abandoned';

/**
 * What an End block says, read from the one folded run state (runs (r)): never a guess of its own
 * that could disagree with the run's header or its message box. `reached`: this End's own block is
 * done; `nested`: it ends a nested workflow, not the run.
 */
export function endWord(state: RunState, reached: boolean, nested: boolean): string {
  if (reached) return nested ? 'This workflow reached its end.' : 'The run reached its end.';
  if (!isFinished(state)) return nested ? 'This workflow has not reached its end yet.' : 'The run has not reached its end yet.';
  if (state === 'done') return nested ? 'This workflow ended at another end.' : 'The run finished at another end.';
  return `The run ended without reaching it: ${RUN_STATE[state].word.toLowerCase()}.`;
}

/** "try 2 of 3" */
export const triesWord = (t: { k: number; max: number }): string => `try ${t.k} of ${t.max}`;

/** "40 s", "12 min", "1 h 4 min", "2 d 3 h". */
export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d} d ${h % 24} h` : `${d} d`;
}

/** When a run's clock stops: its end, or for a run that stopped without one, its last sign of life
 *  (a stopped run's time must not keep counting). Undefined while it goes on. */
export const runEnd = (r: { state: string; endedAt?: string | undefined; lastEventAt?: string | undefined }): string | undefined =>
  r.endedAt ?? (r.state === 'running' || r.state === 'needs-you' ? undefined : r.lastEventAt);

export const between = (from: string, to: string | number | undefined, now: number): string => duration((to === undefined ? now : typeof to === 'number' ? to : Date.parse(to)) - Date.parse(from));

/** A clock time, "07:42", with the day in front when it is not today ("Nov 29 07:42"). */
export function clock(iso: string, now: number = Date.now()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const hm = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
  return new Date(now).toDateString() === d.toDateString() ? hm : `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${hm}`;
}

/** "Last update 4 s ago" (the run page while it runs: no spinner without a last-event time). */
/** A token count as a person reads it: 940, 12.4k, 1.3M. */
export function count(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1e6) return `${(n / 1e3).toFixed(n < 1e4 ? 1 : 0).replace(/\.0$/, '')}k`;
  return `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
}

/**
 * "48k tokens in · 2.3k out", as the agent's harness reported them: every token in counts, new input,
 * cache writes and cache reads alike (runs (k), ADR-0051); the tooltip breaks them down.
 */
export const tokensWord = (t: Tokens): string => `${count(t.input + (t.cacheWrite ?? 0) + (t.cacheRead ?? 0))} tokens in · ${count(t.output)} out`;

/** The breakdown, for a tooltip: what was new input, written, read from the cache. */
export function tokensTitle(t: Tokens, costUsd?: number, run = false): string {
  const parts = [`${count(t.input)} new in`, `${count(t.output)} out`];
  if (t.cacheRead) parts.push(`${count(t.cacheRead)} read from cache`);
  if (t.cacheWrite) parts.push(`${count(t.cacheWrite)} written to cache`);
  // both count every try a loop sent back
  const whose = run ? "Every agent's turns in this run, as their harness reports them" : "This agent's turns, earlier tries included, as its harness reports them";
  return `${whose}: ${parts.join(', ')}${costUsd !== undefined ? ` · about $${costUsd.toFixed(costUsd < 0.1 ? 3 : 2)}` : ''}`;
}

/** "38k of 200k in context": how full an agent's context is now, as its harness reports it during a turn. */
export const contextWord = (c: { used: number; size: number }): string => `${count(c.used)} of ${count(c.size)} in context`;
export const CONTEXT_TITLE = "Tokens in this agent's context right now, of what its model can hold. It updates while the agent works; the totals in and out come when its turn ends.";

/** An agent working now, with what its harness said about its context. */
export const liveContext = (l: { state: string; context?: { used: number; size: number } }): { used: number; size: number } | undefined =>
  l.context && (l.state === 'running' || l.state === 'waiting') ? l.context : undefined;

export const agoWord = (iso: string, now: number): string => `Last update ${duration(now - Date.parse(iso))} ago`;

/** File sizes: "820 B", "12 KB", "1.4 MB". */
export function size(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** The run's own voice in the transcript: the app walking the steps, or, in a run of the old orchestrator, that agent. */
export const runVoiceName = (engine: boolean): string => (engine ? 'Run' : 'Orchestrator');

/** What Send does on a run the app walks itself: it goes straight to the agent's own session (pure, tested). */
export function agentHint(state: RunState, agent: string | undefined, answersNow: boolean): string {
  if (isFinished(state)) return 'The run has finished.';
  if (!agent) return 'It goes straight to the agent at work. With several at once, pick one above.';
  return answersNow && state === 'running' ? `It goes straight to ${agent}, which answers while it works.` : `It goes straight to ${agent}, in its own session.`;
}
