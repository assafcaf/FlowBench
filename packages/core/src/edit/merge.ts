/**
 * Import the workflows of one file into another (authoring QA 9): "Import workflow into this
 * project". The incoming workflows join as nested-able workflows of the open file; its Library is
 * merged by content. An entity with the same name and the same content is the same entity and is
 * kept once; a name only the incoming file uses is added; a name both use for different content
 * is a clash, and the person decides it (never the importer):
 *   - `mine`: the imported blocks use the entity already here;
 *   - `rename`: the incoming entity is added under a free name, and the imported blocks use that.
 * A parameter with one name and two definitions is a clash too, which can only keep `mine`
 * (renaming a parameter would mean rewriting `{{name}}` in prose).
 * Pure: `importWorkflows` returns a new file and never mutates either input.
 */
import type { Param, Slug, Step, WorkflowFile } from '@flowbench/schema';
import { canonicalJson } from '../text/canonical.js';
import { baseOf, COLLECTION, ENTITY_KINDS, entitiesOf, findEntity, renameEntity, setBase, type EntityKind, type LibraryEntity } from './library.js';
import { uniqueName } from './names.js';

/** One name both files use for different content. */
export interface Clash {
  kind: EntityKind | 'param';
  name: Slug;
}

export type ClashChoice = 'mine' | 'rename';

/** The key a clash's choice is filed under. */
export const clashKey = (c: Clash): string => `${c.kind}:${c.name}`;

export interface ImportResult {
  file: WorkflowFile;
  /** The imported root workflow's id here, and every imported workflow's id (root first). */
  root: Slug;
  workflows: Slug[];
  /** Library entities added, with the name each has here. */
  added: Clash[];
  /** Entities the incoming file has that were already here with the same content. */
  same: Clash[];
  /** Clashes decided `rename`: the incoming name and the free name it took. */
  renamed: Array<Clash & { to: Slug }>;
  /** Clashes decided `mine`. */
  kept: Clash[];
}

const sameContent = (a: unknown, b: unknown): boolean => canonicalJson(a, 0) === canonicalJson(b, 0);

/** Names both files use for different content: what the person must decide before importing. */
export function importClashes(here: WorkflowFile, incoming: WorkflowFile): Clash[] {
  const out: Clash[] = [];
  for (const kind of ENTITY_KINDS) {
    for (const e of entitiesOf(incoming, kind)) {
      const mine = findEntity(here, kind, e.name);
      if (mine && !sameContent(mine, e)) out.push({ kind, name: e.name });
    }
  }
  for (const p of incoming.params ?? []) {
    const mine = here.params?.find((x) => x.name === p.name);
    if (mine && !sameContent(mine, p)) out.push({ kind: 'param', name: p.name });
  }
  return out;
}

/** Why an import can't go ahead as asked, or undefined when it can. */
export function importRefusal(clashes: readonly Clash[], choices: ReadonlyMap<string, ClashChoice>): string | undefined {
  for (const c of clashes) {
    const choice = choices.get(clashKey(c));
    if (choice === undefined) return `Choose what to do with the ${c.kind} "${c.name}": both files have one by that name, with different content.`;
    if (c.kind === 'param' && choice !== 'mine') return `The parameter "${c.name}" can only keep the one here: renaming it would change the text that uses it.`;
  }
  return undefined;
}

/** Points every reference to workflow `from` at `to` in `file` (ids, roots, workflow blocks). */
function renameWorkflowId(file: WorkflowFile, from: Slug, to: Slug): void {
  for (const w of file.workflows) {
    if (w.id === from) w.id = to;
    for (const s of w.steps) if (s.kind === 'workflow' && s.workflow === from) s.workflow = to;
  }
  if (file.root === from) file.root = to;
}

const startedCommand = (s: Step): string | undefined => (s.kind === 'trigger' && s.on !== 'called' ? (s.command ?? s.id) : undefined);

/**
 * Adds `incoming`'s workflows and the Library entries they need to `here`. Every clash must have
 * a choice (`importRefusal` says which is missing); throws an Error naming it otherwise.
 */
export function importWorkflows(here: WorkflowFile, incoming: WorkflowFile, choices: ReadonlyMap<string, ClashChoice>): ImportResult {
  const clashes = importClashes(here, incoming);
  const refused = importRefusal(clashes, choices);
  if (refused !== undefined) throw new Error(refused);
  const file = structuredClone(here);
  const them = structuredClone(incoming);
  const renamed: ImportResult['renamed'] = [];
  const kept: Clash[] = [];
  // 1. Clashes: rename the incoming entity everywhere in the incoming file, or keep ours.
  for (const c of clashes) {
    if (choices.get(clashKey(c)) === 'mine' || c.kind === 'param') {
      kept.push(c);
      continue;
    }
    const taken = [...entitiesOf(file, c.kind), ...entitiesOf(them, c.kind)].map((e) => e.name);
    const to = uniqueName(c.name, taken);
    renameEntity(them, c.kind, c.name, to);
    renamed.push({ ...c, to });
  }
  // 2. Library: add what is not here; the same content is the same entity.
  const added: Clash[] = [];
  const same: Clash[] = [];
  const clashed = new Set(kept.map(clashKey));
  for (const kind of ENTITY_KINDS) {
    for (const e of entitiesOf(them, kind)) {
      const mine = findEntity(file, kind, e.name);
      // Where the copy came from travels with it; the same content keeps ours, or theirs if ours has none.
      const base = baseOf(them, kind, e.name);
      if (mine === undefined) {
        add(file, kind, structuredClone(e));
        if (base) setBase(file, kind, e.name, base);
        added.push({ kind, name: e.name });
      } else if (!clashed.has(clashKey({ kind, name: e.name }))) {
        if (base && !baseOf(file, kind, e.name)) setBase(file, kind, e.name, base);
        same.push({ kind, name: e.name });
      }
    }
  }
  for (const p of them.params ?? []) {
    if (file.params?.some((x) => x.name === p.name)) {
      if (!clashed.has(clashKey({ kind: 'param', name: p.name }))) same.push({ kind: 'param', name: p.name });
      continue;
    }
    file.params = [...(file.params ?? []), structuredClone<Param>(p)];
    added.push({ kind: 'param', name: p.name });
  }
  // 3. Workflows: free ids, and free slash commands for the ones a person starts.
  const ids = file.workflows.map((w) => w.id);
  for (const w of [...them.workflows]) {
    const to = uniqueName(w.id, [...ids, ...them.workflows.filter((x) => x !== w).map((x) => x.id)]);
    if (to !== w.id) renameWorkflowId(them, w.id, to);
    ids.push(to);
  }
  const commands = file.workflows.flatMap((w) => w.steps.flatMap((s) => startedCommand(s) ?? []));
  for (const w of them.workflows) {
    for (const s of w.steps) {
      const cmd = startedCommand(s);
      if (s.kind !== 'trigger' || cmd === undefined) continue;
      const free = uniqueName(cmd, commands);
      if (free !== cmd) s.command = free;
      commands.push(free);
    }
  }
  // Names a person tells workflows apart by stay unique too ("Main 2").
  const names = file.workflows.map((w) => w.name);
  for (const w of them.workflows) {
    w.name = uniqueName(w.name, names, ' ');
    names.push(w.name);
  }
  const order = [them.root, ...them.workflows.map((w) => w.id).filter((id) => id !== them.root)];
  file.workflows.push(...order.flatMap((id) => them.workflows.filter((w) => w.id === id)));
  return { file, root: them.root, workflows: order, added, same, renamed, kept };
}

function add(file: WorkflowFile, kind: EntityKind, e: LibraryEntity): void {
  (file.library as unknown as Record<string, LibraryEntity[]>)[COLLECTION[kind]] = [...entitiesOf(file, kind), e];
}
