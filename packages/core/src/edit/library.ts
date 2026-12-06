/**
 * The Library in a WorkflowFile: its collections, renaming an entity everywhere, and who uses
 * one. Pure; the functions that change the file mutate the draft they are given.
 */
import type { AgentDef, ArtifactType, LibraryBase, PluginDef, RuleDef, ScriptDef, SkillDef, Slug, StepKind, WorkflowFile } from '@flowbench/schema';
import { stepNames } from '../graph/index.js';
import { must } from '../fault.js';

export const ENTITY_KINDS = ['agent', 'skill', 'rule', 'artifact', 'script', 'plugin'] as const;
export type EntityKind = (typeof ENTITY_KINDS)[number];

/** Library collection key per entity kind. */
export const COLLECTION = {
  agent: 'agents',
  skill: 'skills',
  rule: 'rules',
  artifact: 'artifacts',
  script: 'scripts',
  plugin: 'plugins',
} as const satisfies Record<EntityKind, string>;

export type LibraryEntity = AgentDef | SkillDef | RuleDef | ArtifactType | ScriptDef | PluginDef;

/** A Library collection (`plugins` is optional in the file: absent = none). */
export function entitiesOf(doc: WorkflowFile, kind: EntityKind): LibraryEntity[] {
  return (doc.library[COLLECTION[kind]] ?? []);
}

export function findEntity(doc: WorkflowFile, kind: EntityKind, name: Slug): LibraryEntity | undefined {
  return entitiesOf(doc, kind).find((e) => e.name === name);
}

/** Removes an entity (references to it stay, and show up as errors). No plugins left: the
 *  `plugins` key goes, so the file is what it was before plugins. */
export function removeEntity(doc: WorkflowFile, kind: EntityKind, name: Slug): void {
  setBase(doc, kind, name, undefined);
  const rest = entitiesOf(doc, kind).filter((e) => e.name !== name);
  if (kind === 'plugin' && !rest.length) delete doc.library.plugins;
  else (doc.library as unknown as Record<string, LibraryEntity[]>)[COLLECTION[kind]] = rest;
}

/** The shared Library version this project's copy came from, as recorded (`library.from`). */
export function baseOf(doc: WorkflowFile, kind: EntityKind, name: Slug): LibraryBase | undefined {
  const b = doc.library.from?.[COLLECTION[kind]]?.[name];
  return b ? { ...b } : undefined;
}

/**
 * Records (or with `undefined`, forgets) where a copy came from. An empty collection and an empty
 * `from` are dropped, so a file that never took from the Library is what it was before.
 */
export function setBase(doc: WorkflowFile, kind: EntityKind, name: Slug, base: LibraryBase | undefined): void {
  const key = COLLECTION[kind];
  const others = Object.entries(doc.library.from?.[key] ?? {}).filter(([n]) => n !== name);
  const here = Object.fromEntries(base ? [...others, [name, { version: base.version, hash: base.hash }]] : others);
  const rest = Object.entries(doc.library.from ?? {}).filter(([k]) => k !== key);
  const from = Object.fromEntries(Object.keys(here).length ? [...rest, [key, here]] : rest);
  if (Object.keys(from).length) doc.library.from = from;
  else delete doc.library.from;
}

const swap = (xs: readonly Slug[], from: Slug, to: Slug): Slug[] => xs.map((x) => (x === from ? to : x));

/** Renames a Library entity and every reference to it, so a rename never breaks the file.
 *  Does nothing when there is no such entity. The caller checks `to` is free. */
export function renameEntity(doc: WorkflowFile, kind: EntityKind, from: Slug, to: Slug): void {
  if (from === to) return;
  const e = findEntity(doc, kind, from);
  if (!e) return;
  e.name = to;
  const base = baseOf(doc, kind, from);
  setBase(doc, kind, from, undefined);
  if (base) setBase(doc, kind, to, base);
  const L = doc.library;
  const steps = doc.workflows.flatMap((w) => w.steps);
  switch (kind) {
    case 'agent':
      for (const s of steps) if (s.kind === 'agent' && s.agent === from) s.agent = to;
      for (const r of L.rules) if (Array.isArray(r.appliesTo)) r.appliesTo = swap(r.appliesTo, from, to);
      break;
    case 'skill':
      for (const a of L.agents) if (a.skills) a.skills = swap(a.skills, from, to);
      for (const s of steps) if (s.kind === 'agent' && s.skills) s.skills = swap(s.skills, from, to);
      break;
    case 'rule':
      for (const a of L.agents) if (a.rules) a.rules = swap(a.rules, from, to);
      for (const s of steps) if (s.kind === 'agent' && s.rules) s.rules = swap(s.rules, from, to);
      break;
    case 'artifact':
      for (const s of steps) {
        for (const p of [...(s.inputs ?? []), ...(s.outputs ?? [])]) if (p.artifact === from) p.artifact = to;
        if (s.reads) s.reads = swap(s.reads, from, to);
      }
      break;
    case 'script':
      for (const s of steps) if ((s.kind === 'script' || s.kind === 'check') && s.script === from) s.script = to;
      for (const a of L.agents) for (const h of a.hooks ?? []) if (h.script === from) h.script = to;
      for (const r of L.rules) if (r.check === from) r.check = to;
      for (const a of L.artifacts) if (a.validator === from) a.validator = to;
      break;
    case 'plugin':
      for (const a of L.agents) if (a.plugins) a.plugins = swap(a.plugins, from, to);
      break;
  }
}

/** A block that uses an entity. */
export interface Usage {
  workflow: Slug;
  workflowName: string;
  step: Slug;
  stepName: string;
  kind: StepKind;
  /** How the block uses it: "runs it", "added here", "through planner", "applies to every
   *  agent", "writes plan", "reads plan", "context". */
  via: string;
  /** True when the block names the entity itself (removing it breaks the block); false when
   *  it comes through the block's agent or a rule for every agent. */
  direct: boolean;
}

/** Blocks that use an entity, directly or through their agent (one entry per block). */
export function usagesOf(doc: WorkflowFile, kind: EntityKind, name: Slug): Usage[] {
  const out: Usage[] = [];
  const agent = (n: Slug) => doc.library.agents.find((a) => a.name === n);
  const names = stepNames(doc);
  for (const w of doc.workflows) {
    const shown = names.get(w.id);
    for (const s of w.steps) {
      const push = (via: string, direct = true) => out.push({ workflow: w.id, workflowName: w.name, step: s.id, stepName: must(shown?.get(s.id), `the name of block "${s.id}"`), kind: s.kind, via, direct });
      switch (kind) {
        case 'agent':
          if (s.kind === 'agent' && s.agent === name) push('runs it');
          break;
        case 'skill':
        case 'rule': {
          if (s.kind !== 'agent') break;
          const own = kind === 'skill' ? s.skills : s.rules;
          const a = agent(s.agent);
          const viaAgent = kind === 'skill' ? a?.skills : a?.rules;
          const star = kind === 'rule' && doc.library.rules.find((r) => r.name === name)?.appliesTo;
          if (own?.includes(name)) push('added here');
          else if (viaAgent?.includes(name)) push(`through ${s.agent}`, false);
          else if (star === '*' || (Array.isArray(star) && star.includes(s.agent))) push('applies to every agent', false);
          break;
        }
        case 'artifact': {
          const ins = (s.inputs ?? []).filter((p) => p.artifact === name).map((p) => p.name);
          const outs = (s.outputs ?? []).filter((p) => p.artifact === name).map((p) => p.name);
          if (outs.length) push(`writes ${outs.join(', ')}`);
          else if (ins.length) push(`reads ${ins.join(', ')}`);
          else if (s.reads?.includes(name)) push('context');
          break;
        }
        case 'script':
          if ((s.kind === 'script' || s.kind === 'check') && s.script === name) push('runs it');
          break;
        case 'plugin':
          if (s.kind === 'agent' && agent(s.agent)?.plugins?.includes(name)) push(`through ${s.agent}`, false);
          break;
      }
    }
  }
  return out;
}

/** Library entries that name an entity: agents (skills, rules, plugins, hook scripts), rules
 *  (appliesTo, check) and artifact types (validator). */
export function libraryUsersOf(doc: WorkflowFile, kind: EntityKind, name: Slug): Array<{ kind: 'agent' | 'rule' | 'artifact'; name: Slug }> {
  const out: Array<{ kind: 'agent' | 'rule' | 'artifact'; name: Slug }> = [];
  for (const a of doc.library.agents)
    if (
      (kind === 'skill' && a.skills?.includes(name)) ||
      (kind === 'rule' && a.rules?.includes(name)) ||
      (kind === 'plugin' && a.plugins?.includes(name)) ||
      (kind === 'script' && a.hooks?.some((h) => h.script === name))
    )
      out.push({ kind: 'agent', name: a.name });
  for (const r of doc.library.rules)
    if ((kind === 'agent' && Array.isArray(r.appliesTo) && r.appliesTo.includes(name)) || (kind === 'script' && r.check === name)) out.push({ kind: 'rule', name: r.name });
  for (const a of doc.library.artifacts) if (kind === 'script' && a.validator === name) out.push({ kind: 'artifact', name: a.name });
  return out;
}
