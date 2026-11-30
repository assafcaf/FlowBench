/**
 * Web-side checks that run beside core validate() (same Diagnostic shape, so the header pill, the
 * canvas status and the Problems list count them). They catch graphs that pass core but are wrong:
 * a Trigger wired straight to an End while other blocks exist (W2), and an agent step whose agent
 * has no role prompt (W3). A gate another output goes around is core's F21. Pure.
 */
import type { ConnectionKind, Diagnostic, Slug, Step, Workflow, WorkflowFile } from '@flowbench/schema';

/** Kinds that start the receiver (core's STARTING_KINDS). */
const STARTS: readonly ConnectionKind[] = ['handoff', 'dispatch', 'after'];

export const WEB_RULES: Record<string, string> = {
  W2: 'A Trigger is not wired straight to an End while the workflow has other blocks',
  W3: 'An agent used by a block has a role prompt',
};

const q = (s: string): string => `"${s}"`;
const list = (xs: string[]): string => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);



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

/** W3: one warning per agent with an empty role prompt, pinned to the first block that uses it. */
function emptyRolePrompts(doc: WorkflowFile): Diagnostic[] {
  const empty = new Set(doc.library.agents.filter((a) => !a.system?.trim()).map((a) => a.name));
  const uses = new Map<string, { wf: Workflow; s: Step }[]>();
  for (const wf of doc.workflows)
    for (const s of wf.steps) if (s.kind === 'agent' && empty.has(s.agent)) uses.set(s.agent, [...(uses.get(s.agent) ?? []), { wf, s }]);
  return [...uses].map(([agent, at]) => ({
    rule: 'W3',
    level: 'warning' as const,
    message: `Agent ${q(agent)} has no role prompt, so ${list(at.map((x) => q(x.s.name)))} ${at.length === 1 ? 'runs' : 'run'} with only the task. Write its role prompt in the Library.`,
    at: { workflow: at[0]!.wf.id, step: at[0]!.s.id, entity: { kind: 'agent' as const, name: agent } },
  }));
}

/** Agents with an empty role prompt that some block uses (W3 covers them, so not a "to do"). */
export function usedEmptyAgents(doc: WorkflowFile): Set<string> {
  return new Set(emptyRolePrompts(doc).map((d) => d.at.entity!.name));
}

export function webChecks(doc: WorkflowFile): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const wf of doc.workflows) {
    const names = new Map(wf.steps.map((s) => [s.id, s.name || s.id]));
    const name = (id: Slug) => names.get(id) ?? id;
    out.push(...triggerToEnd(wf, name));
  }
  out.push(...emptyRolePrompts(doc));
  return out;
}
