/**
 * Two projects with one name (made before names were unique, G17) must still be told apart
 * (tech lead, from the PC): each such row says what differs, in facts a person knows: the
 * workflows in it, when it last ran, and when it was made. Never its id (no internals as text).
 */
import type { RunSummary, WorkflowFile } from '@flowbench/schema';
import type { ProjectMeta } from '../store/projects';
import { ago, when } from '../home/bits';

/** Workflow names a row lists before "+n". */
const SHOWN = 2;

/** "2 workflows: Ship, Deploy · last run 3 h ago · made Dec 4, 10:12 AM": made to the minute, since two may be made the same day. */
export function tellApart(p: Pick<ProjectMeta, 'id' | 'createdAt'>, doc: WorkflowFile | undefined, runs: readonly Pick<RunSummary, 'project' | 'startedAt'>[], now = Date.now()): string {
  const parts: string[] = [];
  if (doc) {
    const names = doc.workflows.map((w) => w.name.trim() || w.id);
    const more = names.length > SHOWN ? ` +${String(names.length - SHOWN)}` : '';
    parts.push(`${String(names.length)} workflow${names.length === 1 ? '' : 's'}: ${names.slice(0, SHOWN).join(', ')}${more}`);
  }
  const last = Math.max(...runs.filter((r) => r.project === p.id).map((r) => Date.parse(r.startedAt)).filter(Number.isFinite), -Infinity);
  parts.push(Number.isFinite(last) ? `last run ${ago(last, now)}` : 'never run');
  if (Number.isFinite(p.createdAt)) parts.push(`made ${when(p.createdAt)}`);
  return parts.join(' · ');
}
