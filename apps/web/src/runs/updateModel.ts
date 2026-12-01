/** Continue a run on a newer version (docs/runs-update.md): the pure parts. */
import type { WorkflowFile } from '@flowbench/schema';
import type { CarryRow, RunSummary } from './api';
import { isFinished } from './words';

/** The newer saved version a run can continue on, or nothing (pure). */
export function updateOffer(run: Pick<RunSummary, 'project' | 'version' | 'workflowId' | 'state' | 'continuedAs'>, latest: { n: number; doc: WorkflowFile } | undefined, project: string): { n: number; doc: WorkflowFile } | undefined {
  if (!latest || run.version === undefined || !run.project || run.project !== project) return undefined;
  if (latest.n <= run.version || isFinished(run.state) || run.continuedAs) return undefined;
  if (!latest.doc.workflows.some((w) => w.id === run.workflowId)) return undefined;
  return latest;
}
/** The rows worth a line: what changes for the run. Steps still to do that nothing touched fold into a count (pure). */
export function carryLines(rows: CarryRow[]): { shown: CarryRow[]; todo: number } {
  const shown = rows.filter((r) => r.fate !== 'todo' || r.why || r.forced);
  return { shown, todo: rows.length - shown.length };
}
