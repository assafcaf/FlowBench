/**
 * Run history on the Runs page (docs/runs-history.md): how a run is named, the day groups, and
 * the one search box's query (`is:` from the state filter, the person's words as typed). Pure.
 */
import type { DeletePlan, RunState, RunSummary } from './api';

/** "Feature #12": the workflow and the run's number, like a CI run. */
export const runName = (r: Pick<RunSummary, 'workflow' | 'n'>): string => (r.n ? `${r.workflow} #${r.n}` : r.workflow);

/** The row's title: the run's own (its input's first line), else its workflow and number. */
export const rowTitle = (r: RunSummary): string => r.title ?? runName(r);

export const STATE_FILTERS: Array<{ value: '' | RunState; label: string }> = [
  { value: '', label: 'All' },
  { value: 'needs-you', label: 'Needs you' },
  { value: 'running', label: 'Running' },
  { value: 'failed', label: 'Failed' },
  { value: 'done', label: 'Done' },
  { value: 'cancelled', label: 'Cancelled' },
];

/** The query the server gets: the state filter as `is:` and the words as typed. */
export const composeQuery = (text: string, state: '' | RunState): string => [state ? `is:${state}` : '', text.trim()].filter(Boolean).join(' ');

const DAY = 86_400_000;
const startOfDay = (t: number): number => {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

/** The group a start time falls in: Today, Yesterday, Earlier this week (7 days), then "October 2026". */
export function dayLabel(iso: string, now: number): string {
  const t = Date.parse(iso);
  const today = startOfDay(now);
  if (t >= today) return 'Today';
  if (t >= today - DAY) return 'Yesterday';
  if (t >= today - 6 * DAY) return 'Earlier this week';
  return new Date(t).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
}

/** Rows in start order (newest first) cut into day groups, in that order. */
export function dayGroups(rows: RunSummary[], now: number): Array<{ label: string; rows: RunSummary[] }> {
  const out: Array<{ label: string; rows: RunSummary[] }> = [];
  for (const r of [...rows].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))) {
    const label = dayLabel(r.startedAt, now);
    const g = out.at(-1);
    if (g?.label === label) g.rows.push(r);
    else out.push({ label, rows: [r] });
  }
  return out;
}

/** What happens to one branch, in words. */
export function branchWord(b: DeletePlan['branches'][number]): string {
  const parts = [b.merged ? `merged into ${b.into}` : b.into ? `not merged into ${b.into}` : 'not merged', b.pushed ? 'pushed' : 'not pushed'];
  if (b.current) parts.push('checked out');
  return parts.join(' · ');
}
