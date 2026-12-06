/**
 * Web-side checks that run beside core validate() (same Diagnostic shape, so the header pill, the
 * canvas status and the Problems list count them). They catch graphs that pass core but are wrong:
 * a Trigger wired straight to an End while other blocks exist (W2). An agent with no role prompt
 * is core's F33; a gate another output goes around is core's F21. Pure.
 */
import type { Diagnostic, Slug, Workflow, WorkflowFile } from '@flowbench/schema';
import { STARTING_KINDS } from '@flowbench/core';
import { nameOf } from '../store/names';

const STARTS = STARTING_KINDS;

export const WEB_RULES: Record<string, string> = {
  W2: 'A Trigger is not wired straight to an End while the workflow has other blocks',
};

const q = (s: string): string => `"${s}"`;



/** W2: Trigger → End directly while other blocks exist: the run can finish without them. */
function triggerToEnd(wf: Workflow, name: (id: Slug) => string): Diagnostic[] {
  const kind = new Map(wf.steps.map((s) => [s.id, s.kind]));
  if (!wf.steps.some((s) => s.kind !== 'trigger' && s.kind !== 'end')) return [];
  return wf.connections
    .filter((c) => STARTS.includes(c.kind) && kind.get(c.from.step) === 'trigger' && kind.get(c.to.step) === 'end')
    .map((c) => ({
      rule: 'W2',
      level: 'warning' as const,
      message: `${q(name(c.from.step))} goes straight to ${q(name(c.to.step))}, so a run can finish without the other blocks. Remove this connection, or put the blocks between them.`,
      at: { workflow: wf.id, connection: c.id },
    }));
}

export function webChecks(doc: WorkflowFile): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const wf of doc.workflows) {
    const name = (id: Slug) => nameOf(doc, wf.id, id);
    out.push(...triggerToEnd(wf, name));
  }
  return out;
}
