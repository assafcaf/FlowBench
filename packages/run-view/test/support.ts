/**
 * Real event logs for the run view's tests: the engine core (`@flowbench/engine` `Run`) runs a
 * plan with workers that answer at once from a script, and every event it writes is kept. A clock
 * that moves one second each time it is read keeps the logs the same on every run.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkRunPlan, type EffectInput, type EffectResult, type EngineEvent, type EngineEventBody, type PlanAgent, type PlanStep, type PlanWf, type RunPlanContract } from '@flowbench/contracts';
import { Run, type LogStore, type WorkerCtx } from '@flowbench/engine';
import { RunFold, type RunFoldOptions } from '../src/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');

/** A compiled plan from its golden file, proven by the contract. */
export function golden(path: string): { plan: RunPlanContract; workflow: string } {
  const raw: unknown = JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
  const entries = typeof raw === 'object' && raw !== null && 'entries' in raw && Array.isArray(raw.entries) ? (raw.entries as unknown[]) : [];
  const first: unknown = entries[0];
  const workflow = typeof first === 'object' && first !== null && 'workflow' in first && typeof first.workflow === 'string' ? first.workflow : undefined;
  if (workflow === undefined) throw new Error(`${path} names no workflow to start`);
  const plan = checkRunPlan(raw, workflow);
  if (!plan.ok) throw new Error(`${path}: ${plan.error.message}`);
  return { plan: plan.value, workflow };
}

export const PIN = {
  project: 'p1',
  versionHash: 'h1',
  version: 3,
  harness: `sha256:${'0'.repeat(64)}`,
  place: { repo: 'shop', base: 'a'.repeat(40), branch: 'flowbench/r1' },
} as const;

class MemLog implements LogStore {
  readonly lines: EngineEvent[] = [];
  load(): Promise<EngineEvent[]> {
    return Promise.resolve(structuredClone(this.lines));
  }
  append(_id: string, evs: readonly EngineEvent[]): Promise<void> {
    this.lines.push(...structuredClone(evs));
    return Promise.resolve();
  }
}

/** A clock that moves one second each time it is read. */
export function clock(): () => string {
  let t = Date.UTC(2026, 0, 1, 9);
  return () => new Date((t += 1000)).toISOString();
}

export type Answer = (i: EffectInput, ctx: WorkerCtx, files: Map<string, number>) => Promise<EffectResult | undefined> | EffectResult | undefined;

/** How an agent turn reports itself by default: its session, two chunks of one message, a thought, a tool call, usage and a plan. */
export function story(ctx: WorkerCtx): void {
  ctx.progress({ kind: 'session', session: `s-${ctx.id}` });
  ctx.progress({ kind: 'text', text: 'Reading ' });
  ctx.progress({ kind: 'text', text: 'the brief.' });
  ctx.progress({ kind: 'text', text: 'Plan first.', thought: true });
  ctx.progress({ kind: 'tool', name: 'Read brief.md', tool: 'Read', ok: true, act: 'read', paths: ['brief.md'] });
  ctx.progress({ kind: 'usage', used: 120, size: 1000, tokens: { input: 7, output: 3 } });
  ctx.progress({ kind: 'plan', entries: [{ content: 'Read', status: 'completed' }, { content: 'Write', status: 'in_progress' }, { content: 'Check', status: 'other' }] });
}

/** The default answer to an effect: every output written, every check, script and merge passes. */
export function plain(i: EffectInput, files: Map<string, number>, asks: (path: string) => boolean = () => false): EffectResult {
  const hashes = (ps: string[]) => Object.fromEntries(ps.map((p) => [p, files.has(p) ? String(files.get(p)) : null]));
  switch (i.kind) {
    case 'turn':
      // it writes its work, never its question file: it asks nothing unless a test says so
      for (const p of i.outputs) if (!asks(p)) files.set(p, files.size + 1);
      return { kind: 'turn', stopReason: 'end_turn', last: '\nDone: wrote it.\nMore.', session: i.session ?? `s-${i.inst}`, hashes: hashes(i.outputs), tokens: { input: 10, output: 5, cacheRead: 2 } };
    case 'snapshot':
      return { kind: 'snapshot', hashes: hashes(i.paths) };
    case 'list':
      return { kind: 'list', lines: ['- T1: Owls', '- T2: Bats'] };
    case 'check':
      return { kind: 'check', passed: true, output: '' };
    case 'script':
      return { kind: 'script', passed: true, output: 'ok' };
    case 'worktree':
      return { kind: 'worktree', dir: `/wt/${i.inst}`, branch: `b/${i.inst}` };
    case 'save':
      return { kind: 'save', branch: `b/${i.inst}` };
    case 'integrate':
      return { kind: 'integrate', ok: true };
    case 'gather':
      return { kind: 'gather', ok: true };
    case 'work':
      return { kind: 'work', branch: 'flowbench/r1', commits: 2, dirty: 0 };
    case 'commit':
      return { kind: 'commit' };
    case 'files':
      return { kind: 'files' };
    case 'deliver':
      return { kind: 'deliver', delivered: true };
  }
}

/** Whether a path is one of the plan's question files (its placeholders match any one folder name). */
export function questionFiles(plan: RunPlanContract): (path: string) => boolean {
  const pats = Object.values(plan.workflows).flatMap((w) => Object.values(w.steps).flatMap((st) => (st.kind === 'agent' && st.brief.question !== undefined ? [st.brief.question] : [])));
  const res = pats.map((q) => new RegExp(`^${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\{[^}]*\\\}/g, '[^/]*')}$`));
  return (path) => res.some((r) => r.test(path));
}

export interface Driven {
  run: Run;
  log: EngineEvent[];
  settle: () => Promise<void>;
}

/** Start a run of `plan` on the real engine; `answer` overrides the default worker answers (undefined = the default). */
export async function drive(
  plan: RunPlanContract,
  o: { workflow?: string; answer?: Answer; inputs?: Record<string, string>; quiet?: boolean; start?: { restartOf?: string; continues?: { run: string; commit: string; carry: string[] }; trial?: { set: string; index: number; of: number } } } = {},
): Promise<Driven> {
  const files = new Map<string, number>();
  const asks = questionFiles(plan);
  const log = new MemLog();
  const errors: unknown[] = [];
  const run = new Run('r1', {
    log,
    now: clock(),
    onError: (_r, e) => errors.push(e),
    workers: {
      perform: async (i, ctx) => {
        if (i.kind === 'turn' && o.quiet !== true) story(ctx);
        return (await o.answer?.(i, ctx, files)) ?? plain(i, files, asks);
      },
    },
  });
  await run.open();
  // every repository value a brief names is set, so no step halts for a missing one
  const params = Object.fromEntries(Object.values(plan.workflows).flatMap((w) => Object.values(w.steps).flatMap((st) => (st.kind === 'agent' ? st.brief.params.map((x) => [x.name, 'value']) : []))));
  await run.start({ plan, ...PIN, ...o.start, workflow: o.workflow ?? 'main', params, inputs: o.inputs ?? { request: '\n  Add CSV export\nto the reports page' } });
  const settle = async () => {
    await run.settled();
    if (errors.length) throw new Error(`the engine reported: ${errors.map(String).join('; ')}`);
  };
  await settle();
  return { run, log: log.lines, settle };
}

/** A fold of every event of a log, checking the view after each one (it must always be drawable). */
export function foldAll(events: readonly EngineEvent[], o: RunFoldOptions = {}): RunFold {
  const f = new RunFold(o);
  for (const e of events) {
    f.apply(e);
    f.view();
  }
  return f;
}

/* ─────────── small plans, built as the compiler builds them ─────────── */

export const agent = (id: string, extra: Partial<PlanAgent> = {}): PlanAgent => ({
  id,
  key: `main.${id}`,
  name: id.charAt(0).toUpperCase() + id.slice(1),
  kind: 'agent',
  agent: `a-${id}`,
  me: id,
  canAsk: false,
  worktree: false,
  commit: false,
  brief: extra.items ? { text: `Do ${id}: {line}.`, outputs: [`.work/runs/{run}/${id}-{item}.md`, `.work/runs/{run}/${id}.md`], checks: [], params: [] } : { text: `Do ${id}.`, outputs: [`.work/runs/{run}/${id}.md`], checks: [], params: [] },
  talksTo: [],
  ...extra,
});

export function planOf(steps: PlanStep[], stages: string[][], more: Record<string, PlanWf> = {}, wf = 'main'): RunPlanContract {
  const all: Record<string, PlanStep> = { start: { id: 'start', key: `${wf}.start`, name: 'Start', kind: 'trigger' }, end: { id: 'end', key: `${wf}.end`, name: 'End', kind: 'end', result: 'success' } };
  for (const s of steps) all[s.id] = s;
  return { format: 'flowbench.runplan/v1', workflows: { [wf]: { id: wf, name: 'Feature', stages: [['start'], ...stages, ['end']], steps: all, isRoot: true }, ...more }, entries: [{ command: 'feature', workflow: wf, trigger: 'start' }] };
}

/* ─────────── hand-written logs ─────────── */

const AT0 = Date.UTC(2026, 0, 1, 9);

/** Events with seq 1, 2, … and a minute between each, from their bodies. */
export function logOf(bodies: EngineEventBody[]): EngineEvent[] {
  return bodies.map((b, i) => ({ ...b, seq: i + 1, at: new Date(AT0 + i * 60_000).toISOString() }));
}

/** RunStarted for a plan, as the engine writes it. */
export function started(plan: RunPlanContract, inputs: Record<string, string> = {}): EngineEventBody {
  return { type: 'RunStarted', contract: 'engine/1.0', runId: 'r1', plan, project: 'p1', versionHash: 'h1', harness: PIN.harness, place: { ...PIN.place }, bindings: [], workflow: 'main', inputs, params: {}, secrets: {} };
}

/** What a test expects to be there. */
export function present<T>(v: T | undefined | null, what: string): T {
  if (v === undefined || v === null) throw new Error(`expected ${what}, found none`);
  return v;
}

/** An agent step that may ask the person, through its question file `<id>-q.md`. */
export const askingAgent = (id: string): PlanAgent =>
  agent(id, { canAsk: true, brief: { text: `Do ${id}.`, outputs: [`.work/runs/{run}/${id}.md`], checks: [], params: [], question: `.work/runs/{run}/${id}-q.md` } });

/** Its first turn writes only its question file (and says `words`); later turns write its work and leave the question as it was. */
export function askOnce(words = 'Which colour?'): Answer {
  let first = true;
  return (i) => {
    if (i.kind !== 'turn') return undefined;
    const q = (p: string) => p.endsWith('-q.md');
    const was = first;
    first = false;
    return { kind: 'turn', stopReason: 'end_turn', last: was ? words : 'Done.', session: 's1', hashes: Object.fromEntries(i.outputs.map((o) => [o, q(o) ? 'q1' : was ? null : 'd1'])), tokens: { input: 1, output: 1 } };
  };
}
