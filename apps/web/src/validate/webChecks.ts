/**
 * Web-side checks that run beside core validate() (same Diagnostic shape, so the header pill, the
 * canvas status and the Problems list count them). They catch graphs that pass core but are wrong:
 * a gate another output goes around (W1), a Trigger wired straight to an End while other blocks
 * exist (W2), and an agent step whose agent has no role prompt (W3). Pure.
 */
import type { Connection, ConnectionKind, Diagnostic, Slug, Step, Workflow, WorkflowFile } from '@flowbench/schema';

/** Kinds that carry an artifact and wake the receiver: what can carry unapproved work past a gate. */
const CARRIES: readonly ConnectionKind[] = ['handoff', 'dispatch'];
/** Kinds that start the receiver (core's STARTING_KINDS). */
const STARTS: readonly ConnectionKind[] = ['handoff', 'dispatch', 'after'];

export const WEB_RULES: Record<string, string> = {
  W1: 'Everything a gate guards passes through it: no other output of the block before it reaches the blocks after it',
  W2: 'A Trigger is not wired straight to an End while the workflow has other blocks',
  W3: 'An agent used by a block has a role prompt',
};

const q = (s: string): string => `"${s}"`;
const list = (xs: string[]): string => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

function outsOf(wf: Workflow, kinds: readonly ConnectionKind[]): Map<Slug, Connection[]> {
  const m = new Map<Slug, Connection[]>();
  for (const c of wf.connections) if (kinds.includes(c.kind)) m.set(c.from.step, [...(m.get(c.from.step) ?? []), c]);
  return m;
}

/** Blocks reachable from `start` along `outs`, never entering `avoid`, nearest first. */
function reach(outs: Map<Slug, Connection[]>, start: Slug[], avoid?: Slug): Set<Slug> {
  const seen = new Set<Slug>();
  const todo = start.filter((s) => s !== avoid);
  while (todo.length) {
    const s = todo.shift()!;
    if (seen.has(s)) continue;
    seen.add(s);
    for (const c of outs.get(s) ?? []) if (c.to.step !== avoid && !seen.has(c.to.step)) todo.push(c.to.step);
  }
  return seen;
}

/** W1: the block before a gate also sends work on to the blocks after it, around the gate. */
function bypassedGates(wf: Workflow, name: (id: Slug) => string, skip: Set<Slug>): Diagnostic[] {
  const out: Diagnostic[] = [];
  const outs = outsOf(wf, CARRIES);
  for (const g of wf.steps) {
    if (g.kind !== 'gate') continue;
    const after = reach(outs, (outs.get(g.id) ?? []).map((c) => c.to.step));
    after.delete(g.id);
    const before = [...new Set(wf.connections.filter((c) => c.to.step === g.id && CARRIES.includes(c.kind)).map((c) => c.from.step))];
    for (const u of before) {
      if (after.has(u)) continue;
      const around = (outs.get(u) ?? []).filter((c) => c.to.step !== g.id && !skip.has(c.id));
      const hits = around.flatMap((c) => {
        const land = [...reach(outs, [c.to.step], g.id)].find((s) => after.has(s));
        return land ? [{ c, land }] : [];
      });
      if (!hits.length) continue;
      const one = hits.length === 1;
      const sends = list(hits.map(({ c }) => `${q(c.from.port ?? 'its output')} to ${q(name(c.to.step))}`));
      const lands = list([...new Set(hits.map((h) => h.land))].map((s) => q(name(s))));
      out.push({
        rule: 'W1',
        level: 'warning',
        message: `Gate ${q(g.name)} is skipped: ${q(name(u))} also sends ${sends} around it, so ${one ? 'it reaches' : 'they reach'} ${lands} unapproved. Pass ${one ? 'it' : 'them'} through ${q(g.name)}, or remove ${one ? 'that connection' : 'those connections'}.`,
        at: { workflow: wf.id, connection: hits[0]!.c.id },
      });
    }
  }
  return out;
}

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
    const w2 = triggerToEnd(wf, name);
    out.push(...w2, ...bypassedGates(wf, name, new Set(w2.map((d) => d.at.connection!))));
  }
  out.push(...emptyRolePrompts(doc));
  return out;
}
