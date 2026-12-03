/**
 * The page of an imported run (docs/cutover-spec.md §6, "Converting old runs"): a run the retired
 * studio engine made, read from its `RunImported` log. Pure. `RunFold` refuses such a log (its
 * first line is not an engine event); a client tells the two apart by the first line
 * (`isImportedStart`) and reads this one here.
 *
 * - The run is marked `imported`, with what was not carried and, when there is no plan, why
 *   (CONV5, CONV6); nothing on it is open: a question it left unanswered is `expired`.
 * - A run its old files left unfinished reads `stopped`, saying it cannot go on; the marker is what
 *   keeps every action away from it, never the state alone.
 */
import { checkImported, type ImportedItem, type RunImported } from '@flowbench/contracts';
import type { NeedsItem, RunState, RunSummary, RunView, StepRow, TranscriptLine } from '@flowbench/schema';
import { RunViewFault } from './fault.js';

/** What an unfinished imported run says, before its own last note. */
export const UNFINISHED = 'The old engine left this run unfinished; imported runs are read only, so it cannot go on. Start it again to run it.';

const STATE: Record<RunImported['end'], RunState> = { done: 'done', failed: 'failed', abandoned: 'abandoned', unfinished: 'stopped' };

const baseName = (p: string): string => p.split(/[\\/]/).filter((x) => x !== '').pop() ?? p;

function itemOf(rid: string, x: ImportedItem): NeedsItem {
  return {
    id: x.id,
    rid,
    kind: x.kind,
    ...(x.key !== undefined ? { key: x.key } : {}),
    ...(x.step !== undefined ? { step: x.step } : {}),
    question: x.question,
    answers: x.answers.map((a) => ({ id: a.id, label: a.label })),
    show: [],
    since: x.since,
    ...(x.answered !== undefined
      ? { answered: { answer: x.answered.answer, label: x.answered.label, at: x.answered.at, by: x.answered.by, ...(x.answered.comment !== undefined ? { comment: x.answered.comment } : {}) } }
      : { expired: true as const }),
  };
}

function summaryOf(r: RunImported, lastAt: string | undefined): RunSummary {
  const state = STATE[r.end];
  const note = r.end === 'unfinished' ? (r.note !== undefined ? `${UNFINISHED} Its last note: ${r.note}` : UNFINISHED) : r.note;
  const opt = <K extends string, V>(k: K, v: V | undefined): Partial<Record<K, V>> => (v === undefined ? {} : ({ [k]: v } as Record<K, V>));
  return {
    rid: r.runId,
    runId: r.runId,
    folder: r.repo ?? r.from.folder,
    folderName: r.repo ?? baseName(r.from.folder),
    command: r.command,
    workflow: r.workflow,
    workflowId: r.workflowId,
    ...opt('branch', r.branch),
    state,
    ...opt('note', note),
    startedAt: r.startedAt,
    ...opt('endedAt', r.endedAt ?? (r.end === 'unfinished' ? undefined : lastAt)),
    open: 0,
    ...opt('costUsd', r.costUsd),
    ...opt('tokens', r.tokens && { input: r.tokens.input, output: r.tokens.output, total: r.tokens.total, ...(r.tokens.cacheRead !== undefined ? { cacheRead: r.tokens.cacheRead } : {}), ...(r.tokens.cacheWrite !== undefined ? { cacheWrite: r.tokens.cacheWrite } : {}) }),
    ...opt('project', r.project),
    ...opt('version', r.version),
    ...opt('harnessHash', r.harnessHash),
    ...opt('title', r.title),
    ...opt('n', r.n),
    ...opt('restartOf', r.restartOf),
    ...opt('restartedAs', r.restartedAs),
    ...opt('continues', r.continues),
    ...opt('continuedAs', r.continuedAs),
    imported: { from: r.from.kind, folder: r.from.folder, lost: [...r.lost], ...(r.plan.compiled ? {} : { plan: r.plan.why }) },
  };
}

/** The run page of an imported log; a log that is not one is a `RunViewFault` (`invalid`), saying why. */
export function importedView(log: readonly unknown[]): { run: RunView; lines: TranscriptLine[] } {
  const r = checkImported(log);
  if (!r.ok) throw new RunViewFault('invalid', `this imported run does not hold: ${r.error.message}`);
  const { run, lines } = r.value;
  const lastAt = lines.at(-1)?.at;
  const steps: StepRow[] = run.steps.map((s) => ({
    key: s.key,
    name: s.name,
    kind: s.kind,
    depth: s.depth,
    ...(s.status !== undefined ? { status: s.status } : {}),
    ...(s.startedAt !== undefined ? { startedAt: s.startedAt } : {}),
    ...(s.endedAt !== undefined ? { endedAt: s.endedAt } : {}),
    ...(s.gate !== undefined ? { gate: { decision: s.gate.decision, ...(s.gate.comment !== undefined ? { comment: s.gate.comment } : {}) } } : {}),
    ...(s.tries !== undefined ? { tries: { ...s.tries } } : {}),
  }));
  const items = run.items.map((x) => itemOf(run.runId, x)).sort((a, b) => (a.since < b.since ? 1 : a.since > b.since ? -1 : 0));
  const view: RunView = {
    ...summaryOf(run, lastAt),
    steps,
    lanes: [],
    items,
    ...(run.request !== undefined ? { request: run.request } : {}),
    files: [],
    ...(lastAt !== undefined ? { lastEventAt: lastAt } : {}),
  };
  return {
    run: view,
    lines: lines.map((l) => ({ at: l.at, kind: l.kind, text: l.text, ...(l.ok !== undefined ? { ok: l.ok } : {}), ...(l.tool !== undefined ? { tool: l.tool } : {}), ...(l.lane !== undefined ? { lane: l.lane } : {}), ...(l.by !== undefined ? { by: l.by } : {}) })),
  };
}
