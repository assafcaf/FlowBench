/** The Runs list's pure parts: each row's one line, the workflow filter, and what Run starts on. */
import type { NeedsItem, RunSummary } from './api';
import { firstLine } from './inboxModel';

/** The row's one line: what it asks when it needs you, else where it is or how it ended. */
export function rowLine(r: RunSummary, items: NeedsItem[] | undefined): string {
  const q = items?.find((i) => !i.answered && !i.expired);
  if (q) return `${q.step ? `${q.step}: ` : ''}${firstLine(q.question)}`;
  if (r.state === 'needs-you') return r.current ? `${r.current} needs an answer` : 'Needs an answer';
  if (r.note && !r.restartedAs) return r.note; // "Restarted from scratch as …": the row links it already
  if (r.state === 'running' || r.state === 'stopped') return r.current ? `At ${r.current}` : '';
  return '';
}

/** The workflows the runs belong to, in the order first seen (the filter shows only with two or more). */
export function workflowsOf(runs: RunSummary[]): Array<{ id: string; name: string }> {
  const seen = new Map<string, string>();
  for (const r of runs) {
    const id = r.workflowId || r.workflow;
    if (!seen.has(id)) seen.set(id, r.workflow);
  }
  return [...seen].map(([id, name]) => ({ id, name }));
}

/** The workflows Run can start (a Trigger with a command), the ones you ran most recently first. */
export function launchOrder<W extends { id: string }>(started: W[], runs: RunSummary[]): W[] {
  const last = new Map<string, string>();
  for (const r of runs) {
    const id = r.workflowId || r.workflow;
    if ((last.get(id) ?? '') < r.startedAt) last.set(id, r.startedAt);
  }
  return started
    .map((w, i) => ({ w, i, t: last.get(w.id) ?? '' }))
    .sort((a, b) => (a.t === b.t ? a.i - b.i : a.t < b.t ? 1 : -1))
    .map((x) => x.w);
}

/** The repo you last ran a workflow in: the dialog starts on it (else on the project's recent one). */
export const lastFolder = (runs: RunSummary[], workflow: string): string | undefined =>
  runs.filter((r) => (r.workflowId || r.workflow) === workflow).sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1))[0]?.folder;
