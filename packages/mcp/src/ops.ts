/**
 * Pure edits on a WorkflowFile for the MCP tools (no fs). Each function mutates the draft it is
 * given; the caller clones, parses (S0) and writes. References are checked by name here, so an
 * unknown agent, skill, artifact type… is refused with the list of valid names. Graph-level
 * problems (an unwired port, a missing End) are left to `validate`, so a workflow can be built
 * one block at a time.
 *
 * Key order: new objects are built in the order types.ts declares; edits keep existing keys
 * where they are and append new ones, so a diff of the file shows only what changed.
 */
import { workflowPorts } from '@flowbench/core';
import {
  PORT_RE,
  WORKFLOW_FORMAT,
  type AgentDef,
  type ArtifactType,
  type Connection,
  type ConnectionKind,
  type Param,
  type Port,
  type PortRef,
  type RuleDef,
  type PluginDef,
  type ScriptDef,
  type SkillDef,
  type Slug,
  type Step,
  type StepKind,
  type TargetConfig,
  type Workflow,
  type WorkflowFile,
} from '@flowbench/schema';

/** A refusal: nothing is written. `validNames` lists the names the caller may pick from. */
export class ToolError extends Error {
  constructor(
    message: string,
    readonly validNames?: string[],
  ) {
    super(message);
  }

  /** @deprecated the old name of `validNames`. */
  get valid(): string[] | undefined {
    return this.validNames;
  }
}

/* ───────── names ───────── */

export function slugify(text: string, fallback = 'item'): string {
  let s = text
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!/^[a-z]/.test(s)) s = s ? `${fallback}-${s}` : fallback;
  return s.slice(0, 48).replace(/-+$/, '');
}

export function uniqueName(base: string, taken: Iterable<string>, sep = '-'): string {
  const set = new Set(taken);
  if (!set.has(base)) return base;
  for (let i = 2; ; i++) if (!set.has(`${base}${sep}${i}`)) return `${base}${sep}${i}`;
}

const list = (xs: string[]): string => (xs.length ? xs.join(', ') : '(none yet)');

/* ───────── a new file ───────── */

/** What the root Trigger hands to the first step: an artifact type (created when the Library
 *  lacks it) and the Trigger output port carrying it. */
export interface TriggerInput {
  /** Port name; default the artifact name with "-" as "_". */
  name?: string;
  /** Artifact type; default the port name with "_" as "-". */
  artifact?: Slug;
  /** For a new artifact type. */
  description?: string;
  format?: ArtifactType['format'];
}

export interface NewWorkflowOpts {
  name: Slug;
  description?: string;
  /** Root workflow description; default = description. */
  rootDescription?: string;
  /** What the slash command takes, as a Trigger output (and its artifact type). */
  input?: TriggerInput;
  version?: string;
  /** Root workflow id; default "main". */
  rootId?: Slug;
  rootName?: string;
  /** Slash command of the root Trigger; default = harness name. */
  command?: Slug;
  argumentHint?: string;
}

/** A port name for an artifact type: "bug-report" → "bug_report". */
export const portFor = (artifact: Slug): string => artifact.replace(/-/g, '_').slice(0, 32);

/** Resolves a TriggerInput into the artifact type to add (if new) and the port. */
function triggerInput(lib: { artifacts: ArtifactType[] }, i: TriggerInput): { port: Port; add?: ArtifactType } {
  const artifact = i.artifact ?? (i.name ? i.name.replace(/_/g, '-') : undefined);
  if (!artifact) throw new ToolError('input needs a name or an artifact (e.g. {"name": "bug_report", "description": "The bug, in words"}).');
  const port: Port = { name: i.name ?? portFor(artifact), artifact };
  if (lib.artifacts.some((a) => a.name === artifact)) return { port };
  return { port, add: { name: artifact, description: i.description ?? '', format: i.format ?? 'markdown' } };
}

/** A file with an empty Library and a root workflow holding a manual Trigger and an End. */
export function blankWorkflow(o: NewWorkflowOpts): WorkflowFile {
  const root = o.rootId ?? 'main';
  const input = o.input ? triggerInput({ artifacts: [] }, o.input) : undefined;
  return {
    format: WORKFLOW_FORMAT,
    harness: { name: o.name, version: o.version ?? '0.1.0', description: o.description ?? '' },
    params: [],
    library: { agents: [], skills: [], rules: [], artifacts: input?.add ? [input.add] : [], scripts: [] },
    workflows: [
      {
        id: root,
        name: o.rootName ?? o.name,
        description: o.rootDescription ?? o.description ?? '',
        steps: [
          {
            id: 'start',
            kind: 'trigger',
            name: 'Start',
            on: 'manual',
            command: o.command ?? o.name,
            ...(o.argumentHint ? { argumentHint: o.argumentHint } : {}),
            outputs: input ? [input.port] : [],
          },
          { id: 'done', kind: 'end', name: 'Done', inputs: [] },
        ],
        connections: [],
      },
    ],
    root,
  };
}

/** A nested workflow: a `called` Trigger and an End. Returns its id. */
export function addWorkflow(doc: WorkflowFile, o: { id?: Slug; name: string; description?: string; input?: TriggerInput }): Slug {
  const id = o.id ?? uniqueName(slugify(o.name, 'flow'), doc.workflows.map((w) => w.id));
  if (doc.workflows.some((w) => w.id === id)) throw new ToolError(`A workflow with the id "${id}" exists. Pick another id.`, doc.workflows.map((w) => w.id));
  const input = o.input ? triggerInput(doc.library, o.input) : undefined;
  if (input?.add) doc.library.artifacts.push(input.add);
  doc.workflows.push({
    id,
    name: o.name,
    description: o.description ?? '',
    steps: [
      { id: 'start', kind: 'trigger', name: 'Start', on: 'called', outputs: input ? [input.port] : [] },
      { id: 'done', kind: 'end', name: 'Done', inputs: [] },
    ],
    connections: [],
  });
  return id;
}

/* ───────── lookups ───────── */

export function wfOf(doc: WorkflowFile, id: Slug | undefined): Workflow {
  const want = id ?? doc.root;
  const wf = doc.workflows.find((w) => w.id === want);
  if (!wf) throw new ToolError(`There is no workflow "${want}". Pick one of: ${list(doc.workflows.map((w) => w.id))}.`, doc.workflows.map((w) => w.id));
  return wf;
}

export function stepOf(wf: Workflow, id: Slug): Step {
  const s = wf.steps.find((x) => x.id === id);
  if (!s) throw new ToolError(`Workflow "${wf.id}" has no step "${id}". Its steps: ${list(wf.steps.map((x) => x.id))}.`, wf.steps.map((x) => x.id));
  return s;
}

/* ───────── Library ───────── */

export const ENTITY_KINDS = ['agent', 'skill', 'rule', 'artifact', 'script', 'plugin'] as const;
export type EntityKind = (typeof ENTITY_KINDS)[number];
export const COLLECTION = { agent: 'agents', skill: 'skills', rule: 'rules', artifact: 'artifacts', script: 'scripts', plugin: 'plugins' } as const;
const WORD: Record<EntityKind, string> = { agent: 'agent', skill: 'skill', rule: 'rule', artifact: 'artifact type', script: 'script', plugin: 'plugin' };

type Entity = AgentDef | SkillDef | RuleDef | ArtifactType | ScriptDef | PluginDef;

/** A Library collection; `plugins` is optional in the file, so `create` adds it when missing. */
function coll(doc: WorkflowFile, kind: EntityKind, create = false): Entity[] {
  const L = doc.library as unknown as Record<string, Entity[] | undefined>;
  const key = COLLECTION[kind];
  if (!L[key] && create) L[key] = [];
  return L[key] ?? [];
}

export const namesOf = (doc: WorkflowFile, kind: EntityKind): Slug[] => coll(doc, kind).map((e) => e.name);

/** Refuses a name the Library does not have, listing the ones it has. */
export function pick(doc: WorkflowFile, kind: EntityKind, name: unknown, where: string): void {
  const names = namesOf(doc, kind);
  if (typeof name === 'string' && names.includes(name)) return;
  throw new ToolError(
    `${where} names ${WORD[kind]} "${String(name)}", which is not in the Library. Pick one of: ${list(names)}, or add it first with add_library_entry (kind "${kind}").`,
    names,
  );
}

function pickAll(doc: WorkflowFile, kind: EntityKind, names: unknown, where: string): void {
  if (names === undefined) return;
  if (!Array.isArray(names)) throw new ToolError(`${where} must be a list of ${WORD[kind]} names.`);
  for (const n of names) pick(doc, kind, n, where);
}

function entityRefs(doc: WorkflowFile, kind: EntityKind, e: Record<string, unknown>): void {
  const who = `${WORD[kind][0]!.toUpperCase()}${WORD[kind].slice(1)} "${String(e.name)}"`;
  if (kind === 'agent') {
    pickAll(doc, 'skill', e.skills, `${who} (skills)`);
    pickAll(doc, 'rule', e.rules, `${who} (rules)`);
    pickAll(doc, 'plugin', e.plugins, `${who} (plugins)`);
    if (Array.isArray(e.hooks)) for (const h of e.hooks as Array<{ script?: unknown }>) pick(doc, 'script', h?.script, `${who} (hook)`);
  } else if (kind === 'rule') {
    if (e.appliesTo !== '*') pickAll(doc, 'agent', e.appliesTo, `${who} (appliesTo)`);
    if (e.check !== undefined) pick(doc, 'script', e.check, `${who} (check)`);
  } else if (kind === 'artifact' && e.validator !== undefined) pick(doc, 'script', e.validator, `${who} (validator)`);
}

const REQUIRED: Record<EntityKind, Record<string, unknown>> = {
  agent: { description: '', system: '' },
  skill: { description: '', instructions: '' },
  rule: { text: '', appliesTo: '*' },
  artifact: { description: '', format: 'markdown' },
  script: { description: '', runtime: 'bash', body: '' },
  plugin: { description: '', servers: [] },
};

export function addEntry(doc: WorkflowFile, kind: EntityKind, entry: Record<string, unknown>): Slug {
  if (!entry || typeof entry !== 'object' || typeof entry.name !== 'string')
    throw new ToolError(`The ${WORD[kind]} needs a "name" (a slug such as "code-reviewer").`);
  const name = entry.name;
  if (namesOf(doc, kind).includes(name)) throw new ToolError(`The Library already has ${WORD[kind]} "${name}". Use update_library_entry to change it.`, namesOf(doc, kind));
  // Required fields get a neutral default so the file stays parseable; the caller's keys first.
  const e: Record<string, unknown> = { name, ...REQUIRED[kind] };
  for (const [k, v] of Object.entries(entry)) if (v !== null && v !== undefined) e[k] = v;
  entityRefs(doc, kind, e);
  (coll(doc, kind, true) as unknown as Record<string, unknown>[]).push(e);
  return name;
}

export function entityOf(doc: WorkflowFile, kind: EntityKind, name: Slug): Entity {
  const e = coll(doc, kind).find((x) => x.name === name);
  if (!e) throw new ToolError(`The Library has no ${WORD[kind]} "${name}". It has: ${list(namesOf(doc, kind))}.`, namesOf(doc, kind));
  return e;
}

/** Merges `set` into an entity (null removes a field); `set.name` renames it and every reference. */
export function updateEntry(doc: WorkflowFile, kind: EntityKind, name: Slug, set: Record<string, unknown>): Slug {
  const e = entityOf(doc, kind, name) as unknown as Record<string, unknown>;
  const { name: to, ...rest } = set;
  for (const [k, v] of Object.entries(rest)) {
    if (v === null) delete e[k];
    else e[k] = v;
  }
  entityRefs(doc, kind, e);
  if (typeof to === 'string' && to !== name) {
    if (namesOf(doc, kind).includes(to)) throw new ToolError(`The Library already has ${WORD[kind]} "${to}". Pick another name.`, namesOf(doc, kind));
    renameEntity(doc, kind, name, to);
    return to;
  }
  return name;
}

const swap = (xs: Slug[] | undefined, from: Slug, to: Slug): Slug[] | undefined => xs?.map((x) => (x === from ? to : x));

function renameEntity(doc: WorkflowFile, kind: EntityKind, from: Slug, to: Slug): void {
  entityOf(doc, kind, from).name = to;
  const L = doc.library;
  const steps = doc.workflows.flatMap((w) => w.steps);
  switch (kind) {
    case 'agent':
      for (const s of steps) if (s.kind === 'agent' && s.agent === from) s.agent = to;
      for (const r of L.rules) if (Array.isArray(r.appliesTo)) r.appliesTo = swap(r.appliesTo, from, to)!;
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

/** Where an entity is used ("main › code (agent)"), for remove_library_entry's notes. */
export function usagesOf(doc: WorkflowFile, kind: EntityKind, name: Slug): string[] {
  const out: string[] = [];
  for (const w of doc.workflows)
    for (const s of w.steps) {
      const hit =
        (kind === 'agent' && s.kind === 'agent' && s.agent === name) ||
        (kind === 'skill' && s.kind === 'agent' && s.skills?.includes(name)) ||
        (kind === 'rule' && s.kind === 'agent' && s.rules?.includes(name)) ||
        (kind === 'script' && (s.kind === 'script' || s.kind === 'check') && s.script === name) ||
        (kind === 'artifact' && ([...(s.inputs ?? []), ...(s.outputs ?? [])].some((p) => p.artifact === name) || s.reads?.includes(name)));
      if (hit) out.push(`step ${w.id} › ${s.id}`);
    }
  for (const a of doc.library.agents) {
    if ((kind === 'skill' && a.skills?.includes(name)) || (kind === 'rule' && a.rules?.includes(name)) || (kind === 'plugin' && a.plugins?.includes(name)) || (kind === 'script' && a.hooks?.some((h) => h.script === name)))
      out.push(`agent ${a.name}`);
  }
  for (const r of doc.library.rules)
    if ((kind === 'agent' && Array.isArray(r.appliesTo) && r.appliesTo.includes(name)) || (kind === 'script' && r.check === name)) out.push(`rule ${r.name}`);
  for (const a of doc.library.artifacts) if (kind === 'script' && a.validator === name) out.push(`artifact ${a.name}`);
  return out;
}

export function removeEntry(doc: WorkflowFile, kind: EntityKind, name: Slug): string[] {
  entityOf(doc, kind, name);
  const used = usagesOf(doc, kind, name);
  const key = COLLECTION[kind];
  const rest = coll(doc, kind).filter((e) => e.name !== name);
  if (kind === 'plugin' && !rest.length) delete doc.library.plugins;
  else (doc.library as unknown as Record<string, Entity[]>)[key] = rest;
  return used;
}

/* ───────── harness meta + params ───────── */

export interface HarnessSet {
  name?: Slug;
  version?: string;
  description?: string;
  namespace?: string | null;
  targets?: TargetConfig[] | null;
  params?: Param[];
  removeParams?: Slug[];
}

export function setHarness(doc: WorkflowFile, o: HarnessSet): void {
  const h = doc.harness as unknown as Record<string, unknown>;
  for (const k of ['name', 'version', 'description', 'namespace', 'targets'] as const) {
    const v = o[k];
    if (v === null) delete h[k];
    else if (v !== undefined) h[k] = v;
  }
  if (o.params?.length || o.removeParams?.length) doc.params ??= [];
  for (const p of o.params ?? []) {
    const i = doc.params!.findIndex((x) => x.name === p.name);
    if (i >= 0) doc.params![i] = { ...doc.params![i], ...p };
    else doc.params!.push(p);
  }
  for (const n of o.removeParams ?? []) {
    if (!doc.params!.some((p) => p.name === n)) throw new ToolError(`There is no param "${n}".`, doc.params!.map((p) => p.name));
    doc.params = doc.params!.filter((p) => p.name !== n);
  }
}

/* ───────── steps ───────── */

/** Kind-specific fields each block takes (besides id, kind, name, description). */
export const STEP_FIELDS: Record<StepKind, readonly string[]> = {
  trigger: ['on', 'command', 'argumentHint', 'schedule', 'event', 'outputs', 'reads'],
  agent: ['agent', 'task', 'doneWhen', 'limits', 'canAskHuman', 'peers', 'rules', 'skills', 'inputs', 'outputs', 'reads'],
  script: ['script', 'args', 'writes', 'timeoutSeconds', 'inputs', 'outputs', 'reads'],
  check: ['script', 'args', 'timeoutSeconds', 'reads'],
  gate: ['question', 'decisions', 'approvers', 'inputs', 'reads'],
  workflow: ['workflow'],
  end: ['result', 'deliver', 'inputs', 'reads'],
};
const BASE_FIELDS = ['id', 'kind', 'name', 'description'];
const STEP_KINDS = Object.keys(STEP_FIELDS) as StepKind[];

/** Which side's ports the author writes for a kind (the rest are fixed by the kind or synced). */
const AUTHORED: Record<StepKind, { inputs: boolean; outputs: boolean }> = {
  trigger: { inputs: false, outputs: true },
  agent: { inputs: true, outputs: true },
  script: { inputs: true, outputs: true },
  check: { inputs: false, outputs: false },
  gate: { inputs: true, outputs: false },
  workflow: { inputs: false, outputs: false },
  end: { inputs: true, outputs: false },
};

function checkFields(kind: StepKind, keys: string[], stepName: string): void {
  const ok = [...BASE_FIELDS, ...STEP_FIELDS[kind]];
  const bad = keys.filter((k) => !ok.includes(k));
  if (bad.length)
    throw new ToolError(
      `A ${kind} block does not take ${bad.map((b) => `"${b}"`).join(', ')} (step "${stepName}"). It takes: ${STEP_FIELDS[kind].join(', ')}.` +
        (kind === 'check' && bad.some((b) => b === 'inputs' || b === 'outputs') ? ' A Script · pass/fail has fixed ports: in → pass, fail.' : '') +
        (kind === 'gate' && bad.includes('outputs') ? ' A Gate\'s outputs are its decisions.' : ''),
      [...STEP_FIELDS[kind]],
    );
}

function checkPorts(doc: WorkflowFile, ports: unknown, where: string): void {
  if (ports === undefined) return;
  if (!Array.isArray(ports)) throw new ToolError(`${where} must be a list of ports like {"name": "plan", "artifact": "plan"}.`);
  const seen = new Set<string>();
  for (const p of ports as Port[]) {
    if (seen.has(p?.name)) throw new ToolError(`${where} has two ports named "${p.name}".`);
    seen.add(p?.name);
    if (p?.artifact !== undefined) pick(doc, 'artifact', p.artifact, `${where} port "${p.name}"`);
  }
}

/** Every reference a step makes, by name. A doneWhen judge may be named before it is added
 *  (a note, and F1 until it exists); every other unknown name is refused. */
function stepRefs(doc: WorkflowFile, wf: Workflow, s: Step, notes: string[] = []): void {
  const who = `Step "${s.id}"`;
  checkPorts(doc, s.inputs, `${who} inputs`);
  checkPorts(doc, s.outputs, `${who} outputs`);
  pickAll(doc, 'artifact', s.reads, `${who} (reads)`);
  switch (s.kind) {
    case 'agent': {
      pick(doc, 'agent', s.agent, who);
      pickAll(doc, 'skill', s.skills, `${who} (skills)`);
      pickAll(doc, 'rule', s.rules, `${who} (rules)`);
      const agentSteps = wf.steps.filter((x) => x.kind === 'agent' && x.id !== s.id).map((x) => x.id);
      for (const p of s.peers ?? [])
        if (!agentSteps.includes(p)) throw new ToolError(`${who} names peer "${p}", which is not another agent step of "${wf.id}". Pick one of: ${list(agentSteps)}.`, agentSteps);
      const judges = wf.steps.filter((x) => x.kind === 'check' || x.kind === 'gate').map((x) => x.id);
      for (const d of s.doneWhen ?? []) {
        if (d.judgedBy === undefined || judges.includes(d.judgedBy)) continue;
        const other = wf.steps.find((x) => x.id === d.judgedBy);
        if (other)
          throw new ToolError(`${who} is judged by "${d.judgedBy}", which is a ${other.kind} block; only a check or gate judges. Pick one of: ${list(judges)}, or a check or gate you add later.`, judges);
        notes.push(`"${d.judgedBy}" (judge of "${s.id}") is not in "${wf.id}" yet: add a check or gate with that id, after "${s.id}".`);
      }
      break;
    }
    case 'script':
    case 'check':
      pick(doc, 'script', s.script, who);
      break;
    case 'workflow': {
      const ids = doc.workflows.map((w) => w.id).filter((id) => id !== wf.id);
      if (!ids.includes(s.workflow)) throw new ToolError(`${who} runs workflow "${s.workflow}", which is not in the file. Pick one of: ${list(ids)}, or add it with add_workflow.`, ids);
      break;
    }
    default:
      break;
  }
}

/** Ports a Workflow block must have: the nested `called` Trigger's outputs and the End inputs. */
export function syncWorkflowPorts(doc: WorkflowFile, s: Step): void {
  if (s.kind !== 'workflow') return;
  const nested = doc.workflows.find((w) => w.id === s.workflow);
  if (!nested) return;
  const strip = (p: Port): Port => ({ name: p.name, ...(p.artifact ? { artifact: p.artifact } : {}) });
  const trigger = nested.steps.find((x) => x.kind === 'trigger');
  const outputs: Port[] = [];
  for (const e of nested.steps) if (e.kind === 'end') for (const p of e.inputs ?? []) if (!outputs.some((o) => o.name === p.name)) outputs.push(strip(p));
  s.inputs = (trigger?.outputs ?? []).map(strip);
  s.outputs = outputs;
}

/** Re-syncs every Workflow block that runs `nestedId` (after its Trigger or Ends changed). */
function resyncCallers(doc: WorkflowFile, nestedId: Slug): void {
  for (const w of doc.workflows) for (const s of w.steps) if (s.kind === 'workflow' && s.workflow === nestedId) syncWorkflowPorts(doc, s);
}

/** Keeps a complete layout complete: a new block goes right of the rightmost one. An empty or
 *  partial layout is left for the editor's Tidy up. Positions of other blocks never move. */
function place(wf: Workflow, id: Slug, position?: { x: number; y: number }): void {
  if (position) {
    wf.layout ??= { positions: {} };
    wf.layout.positions[id] = { x: Math.round(position.x), y: Math.round(position.y) };
    return;
  }
  const pos = wf.layout?.positions;
  const others = wf.steps.filter((s) => s.id !== id);
  if (!pos || !others.length || !others.every((s) => pos[s.id])) return;
  const xs = others.map((s) => pos[s.id]!);
  pos[id] = { x: Math.max(...xs.map((p) => p.x)) + 240, y: Math.min(...xs.map((p) => p.y)) };
}

export interface StepSpec {
  kind: StepKind;
  name: string;
  id?: Slug;
  /** Every other field of the block (agent, task, inputs, question…), as types.ts names them. */
  fields?: Record<string, unknown>;
  position?: { x: number; y: number };
}

const DEFAULTS: Record<StepKind, (doc: WorkflowFile, wf: Workflow) => Record<string, unknown>> = {
  trigger: (doc, wf) => ({ on: wf.id === doc.root ? 'manual' : 'called', outputs: [] }),
  agent: () => ({ agent: '', task: '', inputs: [], outputs: [] }),
  script: () => ({ script: '', inputs: [], outputs: [] }),
  check: () => ({ script: '' }),
  gate: () => ({ question: 'Go ahead?', inputs: [] }),
  workflow: () => ({ workflow: '' }),
  end: () => ({ inputs: [] }),
};

export function addStep(doc: WorkflowFile, wfId: Slug | undefined, spec: StepSpec, notes: string[] = []): Slug {
  const wf = wfOf(doc, wfId);
  if (!STEP_KINDS.includes(spec.kind)) throw new ToolError(`"${spec.kind}" is not a block kind. Pick one of: ${STEP_KINDS.join(', ')}.`, STEP_KINDS);
  const fields = spec.fields ?? {};
  checkFields(spec.kind, Object.keys(fields), spec.name);
  const has = spec.kind === 'trigger' ? wf.steps.find((s) => s.kind === 'trigger') : undefined;
  if (has) throw new ToolError(`"${wf.name}" already has Trigger "${has.name}"; a workflow starts at one. For another way in (another slash command), add a workflow with add_workflow and give its Trigger on "manual".`);
  const id = spec.id ?? uniqueName(slugify(spec.name, spec.kind), wf.steps.map((s) => s.id));
  if (wf.steps.some((s) => s.id === id)) throw new ToolError(`Workflow "${wf.id}" already has a step "${id}". Pick another id.`, wf.steps.map((s) => s.id));
  const merged: Record<string, unknown> = { ...DEFAULTS[spec.kind](doc, wf) };
  for (const [k, v] of Object.entries(fields)) if (v !== null && v !== undefined) merged[k] = v;
  // Key order as in types.ts: base, kind fields, ports.
  const step: Record<string, unknown> = { id, kind: spec.kind, name: spec.name };
  if (fields.description !== undefined) step.description = fields.description;
  for (const k of STEP_FIELDS[spec.kind]) if (merged[k] !== undefined) step[k] = merged[k];
  const s = step as unknown as Step;
  stepRefs(doc, wf, s, notes);
  // Keep Ends last in the file (reading order = flow order); nothing else moves.
  let at = wf.steps.length;
  if (s.kind !== 'end') while (at > 0 && wf.steps[at - 1]!.kind === 'end') at--;
  wf.steps.splice(at, 0, s);
  if (s.kind === 'workflow') syncWorkflowPorts(doc, s);
  if (s.kind === 'trigger' || s.kind === 'end') resyncCallers(doc, wf.id);
  place(wf, id, spec.position);
  return id;
}

/** Merges `set` into a step (null removes a field). `set.id` renames it everywhere. */
export function updateStep(
  doc: WorkflowFile,
  wfId: Slug | undefined,
  id: Slug,
  set: Record<string, unknown>,
  position?: { x: number; y: number },
  notes: string[] = [],
): Slug {
  const wf = wfOf(doc, wfId);
  const s = stepOf(wf, id) as unknown as Record<string, unknown>;
  const kind = s.kind as StepKind;
  if (set.kind !== undefined && set.kind !== kind)
    throw new ToolError(`A step's kind cannot change ("${id}" is a ${kind}). Remove it and add a ${String(set.kind)} block instead.`);
  const { id: newId, kind: _k, ...rest } = set;
  checkFields(kind, Object.keys(rest), String(s.name));
  for (const [k, v] of Object.entries(rest)) {
    if (v === null) {
      if (k === 'name') throw new ToolError('A step needs a name.');
      delete s[k];
    } else s[k] = v;
  }
  stepRefs(doc, wf, s as unknown as Step, notes);
  if (kind === 'workflow') syncWorkflowPorts(doc, s as unknown as Step);
  let final = id;
  if (typeof newId === 'string' && newId !== id) {
    renameStep(wf, id, newId);
    final = newId;
  }
  if (kind === 'trigger' || kind === 'end') resyncCallers(doc, wf.id);
  if (position) place(wf, final, position);
  return final;
}

function renameStep(wf: Workflow, from: Slug, to: Slug): void {
  if (wf.steps.some((s) => s.id === to)) throw new ToolError(`Workflow "${wf.id}" already has a step "${to}".`, wf.steps.map((s) => s.id));
  stepOf(wf, from).id = to;
  for (const c of wf.connections) {
    if (c.from.step === from) c.from.step = to;
    if (c.to.step === from) c.to.step = to;
    if (c.onExhausted === from) c.onExhausted = to;
  }
  for (const s of wf.steps) {
    if (s.kind !== 'agent') continue;
    if (s.peers) s.peers = swap(s.peers, from, to);
    for (const d of s.doneWhen ?? []) if (d.judgedBy === from) d.judgedBy = to;
  }
  const pos = wf.layout?.positions;
  if (pos && pos[from]) wf.layout!.positions = Object.fromEntries(Object.entries(pos).map(([k, v]) => [k === from ? to : k, v]));
}

/** Removes a step, every connection touching it and every reference to it. Returns the
 *  removed connection ids. */
export function removeStep(doc: WorkflowFile, wfId: Slug | undefined, id: Slug): Slug[] {
  const wf = wfOf(doc, wfId);
  const s = stepOf(wf, id);
  wf.steps = wf.steps.filter((x) => x.id !== id);
  const gone = wf.connections.filter((c) => c.from.step === id || c.to.step === id).map((c) => c.id);
  wf.connections = wf.connections.filter((c) => !gone.includes(c.id));
  for (const c of wf.connections) if (c.onExhausted === id) delete c.onExhausted;
  for (const x of wf.steps) {
    if (x.kind !== 'agent') continue;
    if (x.peers) x.peers = x.peers.filter((p) => p !== id);
    for (const d of x.doneWhen ?? []) if (d.judgedBy === id) delete d.judgedBy;
  }
  if (wf.layout) delete wf.layout.positions[id];
  if (s.kind === 'trigger' || s.kind === 'end') resyncCallers(doc, wf.id);
  return gone;
}

/* ───────── connections ───────── */

export const CONNECTION_KINDS: readonly ConnectionKind[] = ['handoff', 'dispatch', 'message', 'after', 'loop'];

/** "step.port" or "step" (or a PortRef) → PortRef. */
export function parseEnd(end: string | PortRef): PortRef {
  if (typeof end !== 'string') return end;
  const i = end.indexOf('.');
  return i < 0 ? { step: end } : { step: end.slice(0, i), port: end.slice(i + 1) };
}

export interface ConnectSpec {
  from: string | PortRef;
  to: string | PortRef;
  kind?: ConnectionKind;
  id?: Slug;
  /** Artifact type for a port this call creates when neither end says it. */
  artifact?: Slug;
  /** Create a missing port on a block whose ports are authored (default true). */
  addPorts?: boolean;
  when?: string;
  maxAttempts?: number;
  onExhausted?: Slug;
  forEach?: string;
  fanOut?: number;
  join?: 'all' | 'first';
}

export interface ConnectResult {
  id: Slug;
  notes: string[];
}

export function connect(doc: WorkflowFile, wfId: Slug | undefined, spec: ConnectSpec): ConnectResult {
  const wf = wfOf(doc, wfId);
  const kind = spec.kind ?? 'handoff';
  if (!CONNECTION_KINDS.includes(kind)) throw new ToolError(`"${kind}" is not a connection kind. Pick one of: ${CONNECTION_KINDS.join(', ')}.`, [...CONNECTION_KINDS]);
  const from = parseEnd(spec.from);
  const to = parseEnd(spec.to);
  const src = stepOf(wf, from.step);
  const dst = stepOf(wf, to.step);
  const notes: string[] = [];

  if (kind !== 'loop' && (spec.maxAttempts !== undefined || spec.onExhausted !== undefined))
    throw new ToolError(`maxAttempts and onExhausted are only for loop connections; this one is a ${kind}. Use kind "loop" or set_loop.`);
  if (kind !== 'dispatch' && (spec.forEach !== undefined || spec.fanOut !== undefined || spec.join !== undefined))
    throw new ToolError(`forEach, fanOut and join are only for dispatch connections; this one is a ${kind}.`);
  if (kind === 'loop' && spec.maxAttempts === undefined)
    throw new ToolError('A loop needs maxAttempts (1–20): how many times the run may go back before it stops or goes to onExhausted.');
  if (spec.onExhausted !== undefined) stepOf(wf, spec.onExhausted);

  if (kind === 'after') {
    if (from.port || to.port) throw new ToolError('An "after" connection is order only: give two step ids without ports ("plan" → "review").');
  } else {
    const ports = workflowPorts(wf, doc.library);
    const outs = ports.get(src.id)!.outputs;
    const ins = ports.get(dst.id)!.inputs;
    // A single port on a side may be left out.
    if (!from.port) {
      if (outs.length === 1) from.port = outs[0]!.name;
      else throw new ToolError(`Say which output of "${src.id}" to connect ("${src.id}.<port>"). Its outputs: ${list(outs.map((p) => p.name))}.`, outs.map((p) => p.name));
    }
    const carried = spec.artifact ?? outs.find((p) => p.name === from.port)?.artifact;
    if (!to.port) {
      const sameType = carried === undefined ? [] : ins.filter((p) => p.artifact === carried);
      if (ins.length === 1) to.port = ins[0]!.name;
      else if (sameType.length === 1) to.port = sameType[0]!.name;
      // A new input is named after what it carries, not after the sender's port ("approve").
      else if (kind !== 'loop' && ins.length === 0 && AUTHORED[dst.kind].inputs) to.port = carried !== undefined ? portFor(carried) : from.port;
      else
        throw new ToolError(
          `Say which input of "${dst.id}" to connect ("${dst.id}.<port>"). Its inputs: ${list(ins.map((p) => `${p.name}${p.artifact ? ` (${p.artifact})` : ''}`))}.` +
            (kind === 'loop' ? ' A loop goes back into the input the step already does its work from; the report travels along as feedback.' : ''),
          ins.map((p) => p.name),
        );
    }
    const out = outs.find((p) => p.name === from.port);
    const inp = ins.find((p) => p.name === to.port);
    const known = spec.artifact ?? out?.artifact ?? inp?.artifact;
    if (spec.artifact !== undefined) pick(doc, 'artifact', spec.artifact, 'connect (artifact)');
    const addPorts = spec.addPorts !== false;
    const create = (s: Step, side: 'inputs' | 'outputs', port: string): void => {
      const have = side === 'inputs' ? ins : outs;
      if (!addPorts || !AUTHORED[s.kind][side] || (side === 'inputs' && kind === 'loop')) {
        const why =
          s.kind === 'check' ? ' A Script · pass/fail has fixed ports: in → pass, fail.' : s.kind === 'gate' && side === 'outputs' ? ' A Gate\'s outputs are its decisions.' : s.kind === 'workflow' ? ' A Workflow block\'s ports come from the nested workflow\'s Trigger and End.' : kind === 'loop' ? ' A loop goes back into an existing input.' : '';
        throw new ToolError(`"${s.id}" has no ${side === 'inputs' ? 'input' : 'output'} "${port}". Its ${side}: ${list(have.map((p) => p.name))}.${why}`, have.map((p) => p.name));
      }
      if (!PORT_RE.test(port)) throw new ToolError(`"${port}" is not a port name: use lower-case letters, digits, dashes and underscores, starting with a letter.`);
      if (known === undefined)
        throw new ToolError(`Neither end says what "${port}" carries. Pass artifact: one of ${list(namesOf(doc, 'artifact'))} (or add an artifact type first).`, namesOf(doc, 'artifact'));
      const arr = ((s as unknown as Record<string, Port[] | undefined>)[side] ??= []);
      arr.push({ name: port, artifact: known });
      notes.push(`Added ${side === 'inputs' ? 'input' : 'output'} "${port}" (${known}) to "${s.id}".`);
    };
    if (!out) create(src, 'outputs', from.port);
    if (!inp) create(dst, 'inputs', to.port);
    if (src.kind === 'trigger' || dst.kind === 'end') resyncCallers(doc, wf.id);
    if (spec.forEach !== undefined && !outs.some((p) => p.name === spec.forEach) && spec.forEach !== from.port)
      throw new ToolError(`forEach names "${spec.forEach}", which "${src.id}" does not output. Its outputs: ${list(outs.map((p) => p.name))}.`, outs.map((p) => p.name));
  }

  const dup = wf.connections.find((c) => c.kind === kind && c.from.step === from.step && c.from.port === from.port && c.to.step === to.step && c.to.port === to.port);
  if (dup) throw new ToolError(`That ${kind} exists already: connection "${dup.id}".`);
  const id = spec.id ?? uniqueName(`c${wf.connections.length + 1}`, wf.connections.map((c) => c.id));
  if (wf.connections.some((c) => c.id === id)) throw new ToolError(`Workflow "${wf.id}" already has a connection "${id}".`, wf.connections.map((c) => c.id));
  const ref = (r: PortRef): PortRef => (r.port ? { step: r.step, port: r.port } : { step: r.step });
  const c: Connection = { id, kind, from: ref(from), to: ref(to) };
  if (spec.when !== undefined) c.when = spec.when;
  if (spec.maxAttempts !== undefined) c.maxAttempts = spec.maxAttempts;
  if (spec.onExhausted !== undefined) c.onExhausted = spec.onExhausted;
  if (spec.forEach !== undefined) c.forEach = spec.forEach;
  if (spec.fanOut !== undefined) c.fanOut = spec.fanOut;
  if (spec.join !== undefined) c.join = spec.join;
  wf.connections.push(c);
  return { id, notes };
}

function matchEnd(r: PortRef, want: PortRef): boolean {
  return r.step === want.step && (want.port === undefined || r.port === want.port);
}

/** Finds connections by id, or by from/to ("step" matches any port of it). */
export function findConnections(wf: Workflow, o: { id?: Slug; connection?: Slug; from?: string; to?: string }): Connection[] {
  if (o.id && !o.connection) o = { ...o, connection: o.id };
  if (o.connection) {
    const c = wf.connections.find((x) => x.id === o.connection);
    if (!c) throw new ToolError(`Workflow "${wf.id}" has no connection "${o.connection}". Its connections: ${list(wf.connections.map((x) => x.id))}.`, wf.connections.map((x) => x.id));
    return [c];
  }
  if (!o.from || !o.to) throw new ToolError(`Give id (the connection id), or both from and to. Connections of "${wf.id}": ${list(wf.connections.map((c) => `${c.id} ${endText(c.from)} → ${endText(c.to)}`))}.`, wf.connections.map((c) => c.id));
  const f = parseEnd(o.from);
  const t = parseEnd(o.to);
  const hits = wf.connections.filter((c) => matchEnd(c.from, f) && matchEnd(c.to, t));
  if (!hits.length) throw new ToolError(`No connection from "${o.from}" to "${o.to}" in "${wf.id}". Its connections: ${list(wf.connections.map((c) => `${c.id} ${endText(c.from)} → ${endText(c.to)}`))}.`, wf.connections.map((x) => x.id));
  return hits;
}

export const endText = (r: PortRef): string => (r.port ? `${r.step}.${r.port}` : r.step);

export function disconnect(doc: WorkflowFile, wfId: Slug | undefined, o: { id?: Slug; connection?: Slug; from?: string; to?: string }): Slug[] {
  const wf = wfOf(doc, wfId);
  const hits = findConnections(wf, o);
  if (hits.length > 1) throw new ToolError(`${hits.length} connections match; give id (one of ${hits.map((c) => c.id).join(', ')}).`, hits.map((c) => c.id));
  wf.connections = wf.connections.filter((c) => c !== hits[0]);
  return [hits[0]!.id];
}

/** Makes a connection a loop (or adds one) with maxAttempts; onExhausted null clears it. */
export function setLoop(
  doc: WorkflowFile,
  wfId: Slug | undefined,
  o: { id?: Slug; connection?: Slug; from?: string; to?: string; maxAttempts: number; onExhausted?: Slug | null },
): ConnectResult {
  const wf = wfOf(doc, wfId);
  let hits: Connection[] = [];
  try {
    hits = findConnections(wf, o);
  } catch (e) {
    if (o.connection || o.id || !o.from || !o.to) throw e;
  }
  if (!hits.length)
    return connect(doc, wfId, { from: o.from!, to: o.to!, kind: 'loop', maxAttempts: o.maxAttempts, ...(o.onExhausted ? { onExhausted: o.onExhausted } : {}) });
  if (hits.length > 1) throw new ToolError(`${hits.length} connections match; give id (one of ${hits.map((c) => c.id).join(', ')}).`, hits.map((c) => c.id));
  const c = hits[0]!;
  if (o.onExhausted) stepOf(wf, o.onExhausted);
  const notes = c.kind === 'loop' ? [] : [`Connection "${c.id}" was a ${c.kind}; it is a loop now.`];
  c.kind = 'loop';
  delete c.forEach;
  delete c.fanOut;
  delete c.join;
  c.maxAttempts = o.maxAttempts;
  if (o.onExhausted === null) delete c.onExhausted;
  else if (o.onExhausted !== undefined) c.onExhausted = o.onExhausted;
  return { id: c.id, notes };
}
