/**
 * What changed between two saved versions, as data a picture can be drawn from: per workflow the
 * status of every block and connection (added, removed, changed, same) and the fields that
 * changed, per Library entry and in the project settings. Pure: no store, no DOM.
 */
import type { Connection, Slug, Step, Workflow, WorkflowFile } from '@flowbench/schema';
import { COLLECTION, type EntityKind } from '../ui/types';
import { asShown } from '../store/names';
import { shownName } from '@flowbench/core';

export type Mark = 'added' | 'removed' | 'changed' | 'same';

export interface FieldChange {
  /** The field in plain words ("Task", "Agent"). */
  field: string;
  from: string;
  to: string;
}

export interface BlockChange {
  id: Slug;
  name: string;
  kind: Step['kind'];
  mark: Mark;
  fields: FieldChange[];
}

export interface WorkflowDiff {
  id: Slug;
  name: string;
  mark: Mark;
  blocks: BlockChange[];
  wires: Map<Slug, Mark>;
  /** Moves only (layout): not counted as a change. */
  moved: boolean;
  renamed?: { from: string; to: string };
  /** Both versions merged: the steps and connections a picture of the change draws. */
  merged: Workflow;
}

export interface EntryChange {
  kind: EntityKind;
  name: string;
  mark: Mark;
  fields: FieldChange[];
}

export interface DocDiff {
  workflows: WorkflowDiff[];
  library: EntryChange[];
  settings: FieldChange[];
  /** Number of things that changed (blocks, connections, entries, settings fields, workflows). */
  count: number;
}

const WORD: Record<string, string> = {
  name: 'Name',
  description: 'Description',
  agent: 'Agent',
  task: 'Task',
  doneWhen: 'Done when',
  limits: 'Limits',
  canAskHuman: 'Can ask a person',
  session: 'Each try',
  peers: 'Talks to',
  rules: 'Rules',
  skills: 'Skills',
  inputs: 'Inputs',
  outputs: 'Outputs',
  reads: 'Reads',
  script: 'Script',
  args: 'Arguments',
  writes: 'Writes',
  timeoutSeconds: 'Timeout',
  question: 'Question',
  decisions: 'Decisions',
  approvers: 'Approvers',
  workflow: 'Runs',
  result: 'Result',
  deliver: 'Deliver',
  on: 'Started by',
  command: 'Command',
  schedule: 'Schedule',
  event: 'Event',
  system: 'System prompt',
  model: 'Model',
  effort: 'Effort',
  tools: 'Tools',
  permissions: 'Permissions',
  hooks: 'Hooks',
  workspace: 'Workspace',
  memory: 'Memory',
  files: 'Files',
  models: 'Models',
  instructions: 'Instructions',
  invocation: 'Invocation',
  context: 'Context',
  text: 'Text',
  check: 'Check',
  format: 'Format',
  path: 'Path',
  template: 'Template',
  validator: 'Validator',
  items: 'Items',
  runtime: 'Runtime',
  body: 'Body',
  namespace: 'Name prefix',
  targets: 'Targets',
  params: 'Params',
  version: 'Harness version',
};
export const fieldWord = (k: string): string => WORD[k] ?? k.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());

/** A value in a few words: strings cut, lists by their names, objects by size. */
export function brief(v: unknown): string {
  if (v === undefined || v === null || v === '') return '—';
  if (typeof v === 'string') {
    const one = v.replace(/\s+/g, ' ').trim();
    return one.length > 60 ? `${one.slice(0, 57)}…` : one;
  }
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) {
    if (!v.length) return '—';
    const names = v.map((x) => (typeof x === 'string' ? x : x && typeof x === 'object' && ('name' in x || 'text' in x || 'id' in x) ? String((x as Record<string, unknown>).name ?? (x as Record<string, unknown>).text ?? (x as Record<string, unknown>).id) : '…'));
    return brief(names.join(', '));
  }
  const n = Object.keys(v as object).length;
  return `${n} setting${n === 1 ? '' : 's'}`;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Fields that differ between two objects (keys in `skip` left out). */
export function fieldsChanged(a: object, b: object, skip: string[] = []): FieldChange[] {
  const A = a as Record<string, unknown>;
  const B = b as Record<string, unknown>;
  const keys = [...new Set([...Object.keys(A), ...Object.keys(B)])].filter((k) => !skip.includes(k));
  return keys.filter((k) => !same(A[k], B[k])).map((k) => ({ field: fieldWord(k), from: brief(A[k]), to: brief(B[k]) }));
}

function diffWorkflow(a: Workflow | undefined, b: Workflow | undefined): WorkflowDiff {
  const w = (b ?? a)!;
  const sa = new Map((a?.steps ?? []).map((s) => [s.id, s]));
  const sb = new Map((b?.steps ?? []).map((s) => [s.id, s]));
  const blocks: BlockChange[] = [];
  for (const s of b?.steps ?? []) {
    const o = sa.get(s.id);
    if (!o)
      blocks.push({
        id: s.id,
        name: shownName(s),
        kind: s.kind,
        mark: 'added',
        fields: [],
      });
    else {
      const fields = fieldsChanged(o, s, ['id']);
      blocks.push({
        id: s.id,
        name: shownName(s),
        kind: s.kind,
        mark: fields.length ? 'changed' : 'same',
        fields,
      });
    }
  }
  for (const s of a?.steps ?? [])
    if (!sb.has(s.id))
      blocks.push({
        id: s.id,
        name: shownName(s),
        kind: s.kind,
        mark: 'removed',
        fields: [],
      });

  const ca = new Map((a?.connections ?? []).map((c) => [c.id, c]));
  const cb = new Map((b?.connections ?? []).map((c) => [c.id, c]));
  const wires = new Map<Slug, Mark>();
  for (const c of b?.connections ?? []) wires.set(c.id, !ca.has(c.id) ? 'added' : same(ca.get(c.id), c) ? 'same' : 'changed');
  for (const c of a?.connections ?? []) if (!cb.has(c.id)) wires.set(c.id, 'removed');

  // The picture of the change: every block and wire of both, placed where the newer one has it.
  const removedSteps = (a?.steps ?? []).filter((s) => !sb.has(s.id));
  const removedWires = (a?.connections ?? []).filter((c) => !cb.has(c.id));
  const positions = { ...(a?.layout?.positions ?? {}), ...(b?.layout?.positions ?? {}) };
  const merged: Workflow = { ...w, steps: [...removedSteps, ...(b?.steps ?? [])], connections: [...removedWires, ...(b?.connections ?? [])] as Connection[], layout: { positions } };

  const touched = blocks.some((x) => x.mark !== 'same') || [...wires.values()].some((m) => m !== 'same');
  const renamed = a && b && a.name !== b.name ? { from: a.name, to: b.name } : undefined;
  const mark: Mark = !a ? 'added' : !b ? 'removed' : touched || renamed || a.description !== b.description ? 'changed' : 'same';
  return { id: w.id, name: w.name, mark, blocks, wires, moved: !!a && !!b && !same(a.layout, b.layout), ...(renamed ? { renamed } : {}), merged };
}

/** What changed from `before` to `after`, compared as they are shown (ADR-0052): blocks by the names
 *  and ports they show, so a stored name that equals the derived one is no change. */
export function diffDocs(before: WorkflowFile, after: WorkflowFile): DocDiff {
  const a = asShown(before);
  const b = asShown(after);
  const ids = [...new Set([...b.workflows.map((w) => w.id), ...a.workflows.map((w) => w.id)])];
  const workflows = ids.map((id) => diffWorkflow(a.workflows.find((w) => w.id === id), b.workflows.find((w) => w.id === id)));

  const library: EntryChange[] = [];
  for (const kind of Object.keys(COLLECTION) as EntityKind[]) {
    const key = COLLECTION[kind];
    const la = new Map<string, object>((a.library[key] ?? []).map((e) => [e.name, e]));
    const lb = new Map<string, object>((b.library[key] ?? []).map((e) => [e.name, e]));
    for (const [name, e] of lb) {
      const o = la.get(name);
      if (!o) library.push({ kind, name, mark: 'added', fields: [] });
      else {
        const fields = fieldsChanged(o, e, ['name']);
        if (fields.length) library.push({ kind, name, mark: 'changed', fields });
      }
    }
    for (const name of la.keys()) if (!lb.has(name)) library.push({ kind, name, mark: 'removed', fields: [] });
  }

  const settings = [...fieldsChanged(a.harness, b.harness), ...(same(a.params, b.params) ? [] : [{ field: 'Params', from: brief(a.params), to: brief(b.params) }])];

  const count =
    workflows.reduce((n, w) => n + (w.mark === 'added' || w.mark === 'removed' ? 1 : w.blocks.filter((x) => x.mark !== 'same').length + [...w.wires.values()].filter((m) => m !== 'same').length + (w.renamed ? 1 : 0)), 0) +
    library.length +
    settings.filter((s) => s.field !== 'Harness version').length;
  return { workflows, library, settings, count };
}

/** "3 blocks added · 1 removed · 2 changed" for one workflow (empty when nothing changed). */
export function blockSummary(w: WorkflowDiff): string {
  const n = (m: Mark) => w.blocks.filter((b) => b.mark === m).length;
  const wires = [...w.wires.values()].filter((m) => m !== 'same').length;
  const parts = [n('added') ? `${n('added')} added` : '', n('removed') ? `${n('removed')} removed` : '', n('changed') ? `${n('changed')} changed` : ''].filter(Boolean);
  const blocks = parts.length ? `Blocks: ${parts.join(', ')}` : '';
  return [blocks, wires ? `${wires} connection${wires === 1 ? '' : 's'}` : '', w.renamed ? 'renamed' : ''].filter(Boolean).join(' · ');
}
