/**
 * Protected parts (ADR-0066): what a save that must keep them may not change. The Registry checks
 * a save with it; the web app marks the parts a draft changed with it. The Registry reads a
 * workflow document loosely (it holds any format), so every part is found by the same few keys the
 * workflow format has had since its first version, and anything not shaped as expected reads as
 * absent: a part that is absent before and after is kept.
 *
 * A part's value is what the compiler reads of it:
 * - an entity: the item named `name` in `library[collection]` (its provenance is not part of it);
 * - a workflow: the workflow with that id, without its layout;
 * - a step: the step, with every connection into or out of it, in a stable order;
 * - a parameter: the item named `name` in `params`.
 * What points at a protected part is part of it too: each step that names a protected agent or
 * script, or a protected workflow, keeps naming it (a new step may use it too); and `root` stays
 * while a workflow or step is protected.
 */
import type { ProtectedPart, WorkflowDocument } from './registry.js';

type Json = unknown;

/** Every object's keys in sorted order, so two values that hold the same compare the same. */
function stable(v: Json): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, Json>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(o[k])}`)
      .join(',')}}`;
  }
  return v === undefined ? 'absent' : JSON.stringify(v);
}

const record = (v: Json): Record<string, Json> | undefined => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, Json>) : undefined);
const list = (v: Json): Record<string, Json>[] => (Array.isArray(v) ? v.map(record).filter((x): x is Record<string, Json> => x !== undefined) : []);
const named = (items: Record<string, Json>[], key: string, value: string): Record<string, Json> | undefined => items.find((x) => x[key] === value);

const workflows = (doc: WorkflowDocument): Record<string, Json>[] => list(doc['workflows']);
const workflowOf = (doc: WorkflowDocument, id: string): Record<string, Json> | undefined => named(workflows(doc), 'id', id);

/** Which step field names which kind of part: a step's `agent` an agent, `script` a script, `workflow` a workflow. */
const POINTERS: ReadonlyArray<{ field: string; points: (name: string) => ProtectedPart }> = [
  { field: 'agent', points: (name) => ({ kind: 'entity', collection: 'agents', name }) },
  { field: 'script', points: (name) => ({ kind: 'entity', collection: 'scripts', name }) },
  { field: 'workflow', points: (workflow) => ({ kind: 'workflow', workflow }) },
];

const same = (a: ProtectedPart, b: ProtectedPart): boolean => stable(a) === stable(b);

/** The part's own value in `doc`, as one comparable text (`absent` when the document does not hold it). */
function valueOf(doc: WorkflowDocument, part: ProtectedPart): string {
  switch (part.kind) {
    case 'entity':
      return stable(named(list(record(doc['library'])?.[part.collection]), 'name', part.name));
    case 'param':
      return stable(named(list(doc['params']), 'name', part.name));
    case 'workflow': {
      const w = workflowOf(doc, part.workflow);
      if (w === undefined) return stable(undefined);
      const { layout: _layout, ...rest } = w;
      return stable(rest);
    }
    case 'step': {
      const w = workflowOf(doc, part.workflow);
      const step = w === undefined ? undefined : named(list(w['steps']), 'id', part.step);
      if (w === undefined || step === undefined) return stable(undefined);
      const touches = (end: Json): boolean => record(end)?.['step'] === part.step;
      const connections = list(w['connections'])
        .filter((c) => touches(c['from']) || touches(c['to']))
        .map(stable)
        .sort();
      return stable({ step, connections });
    }
  }
}

/** Every place in `doc` that points at `part`: "workflow/step.field". */
function pointersTo(doc: WorkflowDocument, part: ProtectedPart): Set<string> {
  const at: string[] = [];
  for (const w of workflows(doc))
    for (const step of list(w['steps']))
      for (const p of POINTERS) {
        const v = step[p.field];
        if (typeof v === 'string' && same(p.points(v), part)) at.push(`${String(w['id'])}/${String(step['id'])}.${p.field}`);
      }
  return new Set(at);
}

/** Whether every place that pointed at `part` before still points at it (a new use is no change to it). */
const kept = (before: WorkflowDocument, after: WorkflowDocument, part: ProtectedPart): boolean => {
  const now = pointersTo(after, part);
  return [...pointersTo(before, part)].every((at) => now.has(at));
};

/** The parts of `parts` that `after` holds differently from `before`: changed, added, removed, or pointed at differently. */
export function protectedTouched(parts: readonly ProtectedPart[], before: WorkflowDocument, after: WorkflowDocument): ProtectedPart[] {
  const rootMoved = stable(before['root']) !== stable(after['root']);
  return parts.filter((p) => {
    if (rootMoved && (p.kind === 'workflow' || p.kind === 'step')) return true;
    return valueOf(before, p) !== valueOf(after, p) || !kept(before, after, p);
  });
}

/** The parts of `parts` that `doc` does not hold. */
export function protectedAbsent(parts: readonly ProtectedPart[], doc: WorkflowDocument): ProtectedPart[] {
  const none = stable(undefined);
  return parts.filter((p) => valueOf(doc, p) === none);
}

/** The list with each part once, in the order first named. */
export function distinctParts(parts: readonly ProtectedPart[]): ProtectedPart[] {
  const seen = new Set<string>();
  return parts.filter((p) => {
    const k = stable(p);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
