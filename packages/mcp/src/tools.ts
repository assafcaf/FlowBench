/**
 * The MCP tools: one definition per tool (zod input shape + handler). Handlers are plain
 * functions over a workflow file path, so tests call them directly and the server only wraps
 * them. Every rule comes from @flowbench/core (`validate`, `compile`, `diffTrees`) and every
 * compile from the same kit and compiler version as the `flowbench` CLI, so the hashes match.
 *
 * Mutating tools: read → edit a copy → parse (S0) → write atomically → validate. An edit that
 * breaks the file's shape is refused and nothing is written; graph-level errors (an unwired
 * port, no End yet) are reported but allowed, so a workflow can be built one call at a time.
 */
import { isAbsolute, resolve } from 'node:path';
import { z } from 'zod';
import { COMPILER_VERSION, compile, diagnosticLine, diffTrees, hasErrors, splitWorkflow, validate } from '@flowbench/core';
import { KIT } from '@flowbench/kit';
import { loadTree } from '@flowbench/cli';
import { parseWorkflow, PICKED_KINDS, type Diagnostic, type Step, type WorkflowFile } from '@flowbench/schema';
import schemaJson from '@flowbench/schema/workflow.schema.json' with { type: 'json' };
import padLike from '../../../examples/pad-like/workflow.json' with { type: 'json' };
import minimal from '../../../skills/flowbench-author/example.workflow.json' with { type: 'json' };
import { describe } from './describe.js';
import { FIELD_PARTS, fieldDocs } from './fields.js';
import { explainRule } from './rulehelp.js';
import { exists, readDoc, writeDoc } from './file.js';
import {
  CONNECTION_KINDS,
  ENTITY_KINDS,
  STEP_FIELDS,
  ToolError,
  addEntry,
  addStep,
  addWorkflow,
  blankWorkflow,
  connect,
  disconnect,
  namesOf,
  removeEntry,
  removeStep,
  setHarness,
  setLoop,
  updateEntry,
  updateStep,
  wfOf,
  endText,
  COLLECTION,
  type ConnectSpec,
  type EntityKind,
  type TriggerInput,
} from './ops.js';

/** What a handler returns; the server sends it as JSON text (isError when ok is false). */
export interface ToolResult {
  ok: boolean;
  [k: string]: unknown;
}

/** Where the workflow documents live. Default: files on disk (file.ts). The editor's Claude panel
 *  passes an in-memory store holding the open workflow, so the same tools edit the canvas. */
export interface DocStore {
  exists: (path: string) => boolean;
  read: (path: string, create?: boolean) => { doc: WorkflowFile; created: boolean };
  write: (path: string, doc: WorkflowFile) => void;
}

export const FILE_STORE: DocStore = { exists, read: readDoc, write: writeDoc };

export interface Ctx {
  /** Relative file paths resolve against this folder (the server's working folder). */
  cwd: string;
  /** Default FILE_STORE. */
  store?: DocStore;
  /** Mutating tools: return every diagnostic, not only the new or changed ones. callTool sets
   *  it from the `allDiagnostics` argument. */
  allDiagnostics?: boolean;
}

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  input: z.ZodRawShape;
  readOnly: boolean;
  run: (ctx: Ctx, args: Record<string, unknown>) => ToolResult;
}

/* ───────── shared pieces ───────── */

export const EXAMPLES: Record<string, { description: string; json: unknown }> = {
  minimal: {
    description: 'Smallest useful workflow: trigger → agent step → Script · pass/fail with a retry loop → gate (reject loops back) → end. Start here.',
    json: minimal,
  },
  'pad-like': {
    description: 'The full PAD-like example: spec, two gates, a nested build workflow with dispatch fan-out, a message, an after, a test loop, params and rules.',
    json: padLike,
  },
};

const pathOf = (ctx: Ctx, file: string): string => (isAbsolute(file) ? file : resolve(ctx.cwd, file));
const storeOf = (ctx: Ctx): DocStore => ctx.store ?? FILE_STORE;

function checks(diags: Diagnostic[]): { valid: boolean; errors: number; warnings: number; diagnostics: string[] } {
  const errors = diags.filter((d) => d.level === 'error').length;
  return { valid: !hasErrors(diags), errors, warnings: diags.length - errors, diagnostics: diags.map(diagnosticLine) };
}

/** The checks after an edit: totals, and the diagnostics that are new or changed since before
 *  the edit (all of them with `all`). `resolved` counts the ones the edit made go away. */
function editChecks(before: Diagnostic[], after: Diagnostic[], all: boolean): Record<string, unknown> {
  const c = checks(after);
  const was = new Set(before.map(diagnosticLine));
  const now = new Set(c.diagnostics);
  const resolved = [...was].filter((l) => !now.has(l)).length;
  return {
    valid: c.valid,
    errors: c.errors,
    warnings: c.warnings,
    diagnosticsShown: all ? 'all' : 'new',
    diagnostics: all ? c.diagnostics : c.diagnostics.filter((l) => !was.has(l)),
    resolved,
  };
}

function refuse(e: unknown): ToolResult {
  if (e instanceof ToolError) return { ok: false, error: e.message, ...(e.validNames ? { validNames: e.validNames } : {}) };
  return { ok: false, error: (e as Error).message ?? String(e) };
}

interface Change {
  did: string;
  notes?: string[];
  [k: string]: unknown;
}

function mutate(ctx: Ctx, file: string, edit: (doc: WorkflowFile) => Change, opts: { create?: boolean; fresh?: WorkflowFile } = {}): ToolResult {
  const path = pathOf(ctx, file);
  const { doc, created } = opts.fresh ? { doc: opts.fresh, created: !storeOf(ctx).exists(path) } : storeOf(ctx).read(path, opts.create ?? true);
  const before = created || opts.fresh ? [] : validate(doc);
  const draft = structuredClone(doc);
  const change = edit(draft);
  const parsed = parseWorkflow(draft);
  if (!parsed.ok)
    return {
      ok: false,
      error: 'This edit would leave a file that is not a FlowBench workflow, so nothing was written. Fix the fields named below.',
      diagnostics: parsed.diagnostics.map(diagnosticLine),
    };
  storeOf(ctx).write(path, draft);
  const { did, notes, ...extra } = change;
  return { ok: true, file: path, ...(created ? { created: true } : {}), did, ...(notes?.length ? { notes } : {}), ...extra, ...editChecks(before, validate(draft), ctx.allDiagnostics === true) };
}

/* ───────── zod pieces ───────── */

const file = z.string().describe('Path to the workflow .json file, relative to the server\'s working folder. Created if missing (blank workflow named after the file).');
const workflow = z.string().optional().describe('Workflow id; default the root workflow.');
const kind = z.enum(ENTITY_KINDS).describe('Library kind: agent, skill, rule, artifact (artifact type), script or plugin (MCP servers agents use, e.g. Jira; credentials only as ${NAME}, never values).');
const port = z.object({ name: z.string(), artifact: z.string().optional(), required: z.boolean().optional() });
const position = z.object({ x: z.number(), y: z.number() }).optional().describe('Canvas position; default: right of the rightmost block when the layout is complete, else left to the editor\'s Tidy up.');
const record = z.record(z.string(), z.unknown());
const end = z.string().describe('"step.port", or "step" when the port can be inferred: the step has one port on that side, exactly one port of the carried type, or no inputs yet (a new input named after the artifact is created). Kind "after" takes "step" only.');
const input = z
  .object({
    name: z.string().optional().describe('Port name; default the artifact name with _ for -.'),
    artifact: z.string().optional().describe('Artifact type; created in the Library when missing. Default the port name with - for _.'),
    description: z.string().optional().describe('Description of a new artifact type.'),
    format: z.enum(['markdown', 'json', 'code', 'diff', 'file', 'link']).optional(),
  })
  .optional()
  .describe('What the Trigger hands to the first step, e.g. {"name": "bug_report", "description": "The bug, in words"}: a Trigger output and its artifact type.');

const str = (a: Record<string, unknown>, k: string): string => a[k] as string;
const opt = <T>(a: Record<string, unknown>, k: string): T | undefined => a[k] as T | undefined;

/* ───────── the tools ───────── */

export const TOOLS: ToolDef[] = [
  {
    name: 'get_schema',
    title: 'Workflow JSON Schema',
    description:
      'The JSON Schema (draft 2020-12) of flowbench.workflow/v1, generated from the same zod schema the CLI and the web app parse with, plus `fields`: one line per field saying what it means ("connection.forEach": …). ' +
      `part narrows fields to one of: ${FIELD_PARTS.join(', ')} (then the schema is left out).`,
    input: { part: z.string().optional().describe(`Only the field descriptions of one part: ${FIELD_PARTS.join(', ')}.`) },
    readOnly: true,
    run: (_ctx, a) => {
      if (a.part === undefined) return { ok: true, schema: schemaJson, fields: fieldDocs() };
      const part = str(a, 'part');
      if (!FIELD_PARTS.includes(part)) throw new ToolError(`There is no part "${part}".`, FIELD_PARTS);
      return { ok: true, part, fields: fieldDocs(part) };
    },
  },
  {
    name: 'list_examples',
    title: 'List example workflows',
    description: 'Example workflow files to copy patterns from (get one with get_example).',
    input: {},
    readOnly: true,
    run: () => ({ ok: true, examples: Object.entries(EXAMPLES).map(([name, e]) => ({ name, description: e.description })) }),
  },
  {
    name: 'get_example',
    title: 'Get an example workflow',
    description: 'One example workflow file as JSON.',
    input: { name: z.string().describe('Example name from list_examples.') },
    readOnly: true,
    run: (_ctx, a) => {
      const e = EXAMPLES[str(a, 'name')];
      if (!e) return { ok: false, error: `There is no example "${str(a, 'name')}".`, validNames: Object.keys(EXAMPLES) };
      return { ok: true, name: a.name, workflow: e.json };
    },
  },
  {
    name: 'new_workflow',
    title: 'New workflow file',
    description:
      'Create a workflow file: harness meta, an empty Library, and a root workflow with a manual Trigger "start" (the slash command) and an End "done", joined by a hand-off of the input (default "request"); the first connection from another step into "done" replaces that hand-off. ' +
      'Give input to have the Trigger hand something to the first step (it adds the artifact type too). Refuses an existing file unless overwrite is true.',
    input: {
      file,
      name: z.string().describe('Harness name, a slug ("review-loop"); also the default slash command.'),
      description: z.string().optional().describe('What the harness does; also the root workflow description unless rootDescription is given.'),
      rootDescription: z.string().optional(),
      input,
      version: z.string().optional().describe('Semver; default 0.1.0.'),
      rootId: z.string().optional().describe('Root workflow id; default "main".'),
      rootName: z.string().optional().describe('Root workflow display name; default = name.'),
      command: z.string().optional().describe('Slash command of the root Trigger; default = name.'),
      argumentHint: z.string().optional().describe('e.g. "<ticket or file>".'),
      overwrite: z.boolean().optional(),
    },
    readOnly: false,
    run: (ctx, a) => {
      if (storeOf(ctx).exists(pathOf(ctx, str(a, 'file'))) && !a.overwrite)
        throw new ToolError(`${str(a, 'file')} exists. Edit it with the other tools, or pass overwrite: true to start again.`);
      const fresh = blankWorkflow({
        name: str(a, 'name'),
        ...(a.description !== undefined ? { description: str(a, 'description') } : {}),
        ...(a.version !== undefined ? { version: str(a, 'version') } : {}),
        ...(a.rootId !== undefined ? { rootId: str(a, 'rootId') } : {}),
        ...(a.rootName !== undefined ? { rootName: str(a, 'rootName') } : {}),
        ...(a.command !== undefined ? { command: str(a, 'command') } : {}),
        ...(a.argumentHint !== undefined ? { argumentHint: str(a, 'argumentHint') } : {}),
        ...(a.rootDescription !== undefined ? { rootDescription: str(a, 'rootDescription') } : {}),
        ...(a.input ? { input: a.input as TriggerInput } : {}),
      });
      const out = fresh.workflows[0]!.steps[0]!.outputs?.[0];
      return mutate(ctx, str(a, 'file'), () => ({ did: `Created workflow "${fresh.root}" with steps start (trigger${out ? `, output ${out.name}${out.artifact ? `:${out.artifact}` : ''}` : ''}) and done (end)${out ? `, joined by a hand-off of ${out.name}` : ''}.` }), { fresh });
    },
  },
  {
    name: 'describe',
    title: 'Describe a workflow',
    description: 'Compact summary: harness, params, Library names, every workflow\'s steps (with effective ports name:artifact, ? = optional) and connections, then the checks. Read this before editing.',
    input: { file },
    readOnly: true,
    run: (ctx, a) => {
      const { doc } = storeOf(ctx).read(pathOf(ctx, str(a, 'file')));
      const diags = validate(doc);
      if (!parseWorkflow(doc).ok) return { ok: true, summary: 'The file does not match flowbench.workflow/v1 yet; fix these first.', ...checks(diags) };
      return { ok: true, summary: describe(doc, diags), ...checks(diags) };
    },
  },
  {
    name: 'list_library',
    title: 'List Library entries',
    description: 'Library entries (agents, skills, rules, artifact types, scripts, plugins) as stored; give kind for one list, name for one entry.',
    input: { file, kind: kind.optional(), name: z.string().optional() },
    readOnly: true,
    run: (ctx, a) => {
      const { doc } = storeOf(ctx).read(pathOf(ctx, str(a, 'file')));
      const kinds = a.kind ? [a.kind as EntityKind] : [...ENTITY_KINDS];
      const out: Record<string, unknown> = {};
      for (const k of kinds) {
        const items = (doc.library?.[COLLECTION[k]] ?? []) as Array<{ name: string }>;
        if (a.name !== undefined) {
          const one = items.find((e) => e.name === a.name);
          if (one) return { ok: true, kind: k, entry: one };
          continue;
        }
        out[COLLECTION[k]] = items;
      }
      if (a.name !== undefined) throw new ToolError(`The Library has no ${a.kind ?? 'entry'} "${str(a, 'name')}".`, kinds.flatMap((k) => namesOf(doc, k)));
      return { ok: true, library: out };
    },
  },
  {
    name: 'add_library_entry',
    title: 'Add a Library entry',
    description:
      'Add an agent ({name, description, system, model, tools, skills, rules…}), skill ({name, description, instructions}), rule ({name, text, appliesTo: "*" | [agents]}), artifact type ({name, description, format: markdown|json|code|diff|file|link, path?, template?}) or script ({name, description, runtime: bash|python3|node, body}). Names it references must exist.',
    input: { file, kind, entry: record.describe('The entity, with types.ts field names.') },
    readOnly: false,
    run: (ctx, a) =>
      mutate(ctx, str(a, 'file'), (doc) => {
        const name = addEntry(doc, a.kind as EntityKind, a.entry as Record<string, unknown>);
        return { did: `Added ${String(a.kind)} "${name}" to the Library.` };
      }),
  },
  {
    name: 'update_library_entry',
    title: 'Update a Library entry',
    description: 'Merge fields into a Library entry; a null value removes that field. set.name renames it and every reference to it.',
    input: { file, kind, name: z.string(), set: record },
    readOnly: false,
    run: (ctx, a) =>
      mutate(ctx, str(a, 'file'), (doc) => {
        const n = updateEntry(doc, a.kind as EntityKind, str(a, 'name'), a.set as Record<string, unknown>);
        return { did: n === a.name ? `Updated ${String(a.kind)} "${n}".` : `Renamed ${String(a.kind)} "${str(a, 'name')}" to "${n}" and every reference to it.` };
      }),
  },
  {
    name: 'remove_library_entry',
    title: 'Remove a Library entry',
    description: 'Remove a Library entry. Steps or entities still naming it are listed and show up as errors until changed.',
    input: { file, kind, name: z.string() },
    readOnly: false,
    run: (ctx, a) =>
      mutate(ctx, str(a, 'file'), (doc) => {
        const used = removeEntry(doc, a.kind as EntityKind, str(a, 'name'));
        return {
          did: `Removed ${String(a.kind)} "${str(a, 'name')}".`,
          notes: used.map((u) => (u.direct ? `Still named by ${u.text}: change or remove it.` : `Was used by ${u.text}.`)),
        };
      }),
  },
  {
    name: 'set_harness',
    title: 'Set harness meta and params',
    description: 'Change harness name, version, description, namespace or targets (null clears it; targets = [{id: claude|codex|pi, models?, effort?}]); upsert params ({name, description, scope: compile|target, value}) used as {{name}} in text; removeParams by name.',
    input: {
      file,
      name: z.string().optional(),
      version: z.string().optional(),
      description: z.string().optional(),
      namespace: z.string().nullable().optional(),
      targets: z.array(z.object({ id: z.string(), orchestration: z.enum(['native', 'exec']).optional(), models: z.record(z.string(), z.string()).optional(), effort: z.record(z.string(), z.string()).optional() })).nullable().optional(),
      params: z.array(z.object({ name: z.string(), description: z.string(), scope: z.enum(['compile', 'target']), value: z.string().optional() })).optional(),
      removeParams: z.array(z.string()).optional(),
    },
    readOnly: false,
    run: (ctx, a) =>
      mutate(ctx, str(a, 'file'), (doc) => {
        const { file: _f, ...rest } = a;
        setHarness(doc, rest);
        return { did: 'Updated the harness.' };
      }),
  },
  {
    name: 'add_workflow',
    title: 'Add a nested workflow',
    description: 'Add a workflow (a called Trigger "start" and an End "done", joined by an after); use it from a block with add_step kind "workflow", fields {workflow: id}. input gives the Trigger an output (the block\'s input). For another slash command, set its Trigger on "manual" (and command) with update_step: a workflow has one Trigger, so each command is its own workflow.',
    input: { file, name: z.string(), id: z.string().optional(), description: z.string().optional(), input },
    readOnly: false,
    run: (ctx, a) =>
      mutate(ctx, str(a, 'file'), (doc) => {
        const id = addWorkflow(doc, {
          name: str(a, 'name'),
          ...(a.id ? { id: str(a, 'id') } : {}),
          ...(a.description ? { description: str(a, 'description') } : {}),
          ...(a.input ? { input: a.input as TriggerInput } : {}),
        });
        return { did: `Added workflow "${id}".`, workflow: id };
      }),
  },
  {
    name: 'split_workflow',
    title: 'Split a workflow at a Trigger',
    description:
      'The fix for C26 "more than one Trigger": move one Trigger, with the steps only it reaches (over handoff, dispatch, after and loops) and the connections among them, into a new workflow named after it. ' +
      'The Trigger keeps its id, on and command, so its slash command stays the same. Steps both Triggers reach stay in the original: a shared End is copied into the new workflow; any other shared step stays only in the original, its connections from the moved part are cut, and both are listed (shared, cut) so you can rewire them.',
    input: { file, workflow, trigger: z.string().describe('Id of the Trigger to move out.') },
    readOnly: false,
    run: (ctx, a) =>
      mutate(ctx, str(a, 'file'), (doc) => {
        const wfId = opt<string>(a, 'workflow') ?? doc.root;
        let r: ReturnType<typeof splitWorkflow>;
        try {
          r = splitWorkflow(doc, wfId, str(a, 'trigger'));
        } catch (e) {
          const wf = doc.workflows.find((w) => w.id === wfId);
          throw new ToolError((e as Error).message, wf ? wf.steps.filter((s) => s.kind === 'trigger').map((s) => s.id) : doc.workflows.map((w) => w.id));
        }
        doc.workflows = r.file.workflows;
        const notes: string[] = [];
        if (r.copiedEnds.length) notes.push(`Copied End${r.copiedEnds.length > 1 ? 's' : ''} ${r.copiedEnds.map((x) => `"${x}"`).join(', ')} into "${r.workflow}"; the original keeps ${r.copiedEnds.length > 1 ? 'them' : 'it'}.`);
        if (r.shared.length) notes.push(`Kept ${r.shared.map((x) => `"${x}"`).join(', ')} in "${wfId}": the other Trigger reaches ${r.shared.length > 1 ? 'them' : 'it'} too. Cut ${r.cut.map((c) => c.id).join(', ')}; rewire the moved part (e.g. use "${wfId}" or a new workflow as a block).`);
        else if (r.cut.length) notes.push(`Cut ${r.cut.map((c) => c.id).join(', ')}: ${r.cut.length > 1 ? 'they' : 'it'} crossed between the two workflows.`);
        return { did: `Moved Trigger "${str(a, 'trigger')}" and ${r.moved.length - 1} step${r.moved.length === 2 ? '' : 's'} into new workflow "${r.workflow}".`, workflow: r.workflow, moved: r.moved, shared: r.shared, copiedEnds: r.copiedEnds, cut: r.cut.map((c) => c.id), notes };
      }),
  },
  {
    name: 'add_step',
    title: 'Add a block',
    description:
      'Add a block. kind: trigger | agent (an Agent step: runs a Library agent with a task) | script | check (Script · pass/fail: fixed ports in → pass, fail) | gate (human decision; decisions default approve, reject) | workflow (nested) | end. ' +
      'Ports: inputs/outputs [{name, artifact}] (artifact = Library artifact type); connect can also create them. Other fields go in fields, e.g. ' +
      Object.entries(STEP_FIELDS)
        .map(([k, f]) => `${k}: ${f.join(', ')}`)
        .join('; ') +
      '.',
    input: {
      file,
      workflow,
      kind: z.enum(['trigger', 'agent', 'script', 'check', 'gate', 'workflow', 'end']),
      name: z.string().optional().describe('The block\'s own name. Leave it out and the block shows the name it gets from what it runs (its agent, script or workflow; a gate: "Approve <what it decides on>"). The id is the slug of the name, else of what it runs, unless id is given.'),
      id: z.string().optional(),
      description: z.string().optional(),
      agent: z.string().optional().describe('agent: Library agent name.'),
      task: z.string().optional().describe('agent: what this station does (Markdown).'),
      script: z.string().optional().describe('script / check: Library script name.'),
      question: z.string().optional().describe('gate: what the human is asked.'),
      inputs: z.array(port).optional(),
      outputs: z.array(port).optional(),
      fields: record.optional().describe('Any other field of the block, as types.ts names it (doneWhen, decisions, on, command, workflow, deliver…). get_schema part "agent-step" etc. says what each means.'),
      position,
      connectFrom: z.string().optional().describe('Also connect "step.port" → this block, in the same call (port of this block inferred or created).'),
      connectTo: z.string().optional().describe('Also connect this block → "step.port", in the same call.'),
      connectKind: z.enum(PICKED_KINDS).optional().describe('Kind of those connections; default handoff. Loops: use set_loop.'),
    },
    readOnly: false,
    run: (ctx, a) =>
      mutate(ctx, str(a, 'file'), (doc) => {
        const fields: Record<string, unknown> = { ...((a.fields as Record<string, unknown>) ?? {}) };
        for (const k of ['description', 'agent', 'task', 'script', 'question', 'inputs', 'outputs']) if (a[k] !== undefined) fields[k] = a[k];
        const notes: string[] = [];
        const wf = opt<string>(a, 'workflow');
        const id = addStep(
          doc,
          wf,
          {
            kind: a.kind as Step['kind'],
            ...(typeof a.name === 'string' ? { name: a.name } : {}),
            ...(a.id ? { id: str(a, 'id') } : {}),
            fields,
            ...(a.position ? { position: a.position as { x: number; y: number } } : {}),
          },
          notes,
        );
        const kindOf = (a.connectKind as ConnectSpec['kind']) ?? 'handoff';
        const wired: string[] = [];
        for (const [from, to] of [
          [opt<string>(a, 'connectFrom'), id],
          [id, opt<string>(a, 'connectTo')],
        ] as const) {
          if (!from || !to) continue;
          const r = connect(doc, wf, { from, to, kind: kindOf });
          const c = wfOf(doc, wf).connections.find((x) => x.id === r.id)!;
          wired.push(`${endText(c.from)} → ${endText(c.to)} (${kindOf}, id "${r.id}")`);
          notes.push(...r.notes);
        }
        return { did: `Added ${String(a.kind)} "${str(a, 'name')}" with id "${id}"${wired.length ? ` and connected ${wired.join(', ')}` : ''}.`, step: id, notes };
      }),
  },
  {
    name: 'update_step',
    title: 'Update a block',
    description: 'Merge fields into a block (null removes a field; kind cannot change). set.id renames the step and every connection and reference to it.',
    input: { file, workflow, step: z.string(), set: record, position },
    readOnly: false,
    run: (ctx, a) =>
      mutate(ctx, str(a, 'file'), (doc) => {
        const notes: string[] = [];
        const id = updateStep(doc, opt(a, 'workflow'), str(a, 'step'), (a.set as Record<string, unknown>) ?? {}, opt(a, 'position'), notes);
        return { did: id === a.step ? `Updated step "${id}".` : `Renamed step "${str(a, 'step')}" to "${id}".`, step: id, notes };
      }),
  },
  {
    name: 'remove_step',
    title: 'Remove a block',
    description: 'Remove a block, its connections, its canvas position and every reference to it (peers, judgedBy, onExhausted).',
    input: { file, workflow, step: z.string() },
    readOnly: false,
    run: (ctx, a) =>
      mutate(ctx, str(a, 'file'), (doc) => {
        const gone = removeStep(doc, opt(a, 'workflow'), str(a, 'step'));
        return { did: `Removed step "${str(a, 'step')}"${gone.length ? ` and connections ${gone.join(', ')}` : ''}.` };
      }),
  },
  {
    name: 'connect',
    title: 'Connect two blocks',
    description:
      'Add a connection. kind: handoff (default; passes an artifact, starts the receiver) | dispatch (starts new instances: forEach = the name of the source output port listing the items, fanOut, join) | message (note to a running step) | after (order only, no ports) | loop (go back; from a check "fail" or a gate decision; needs maxAttempts). ' +
      'A loop goes back into the input the step already does its work from (types need not match: it re-enters, and the check\'s report or the reviewer\'s words travel along as feedback). ' +
      'A missing port on an agent/script/trigger/gate/end block is created, named after and typed with the artifact it carries; `did` says which.',
    input: {
      file,
      workflow,
      from: end,
      to: end,
      kind: z.enum(CONNECTION_KINDS).optional(),
      id: z.string().optional(),
      artifact: z.string().optional().describe('Artifact type for a port this call creates when neither end has one.'),
      addPorts: z.boolean().optional().describe('Default true.'),
      when: z.string().optional(),
      maxAttempts: z.number().int().optional().describe('loop only: 1–20.'),
      onExhausted: z.string().optional().describe('loop only: step to go to when tries run out; default halt and ask the human.'),
      forEach: z.string().optional().describe('dispatch only: the source output listing the items.'),
      fanOut: z.number().int().optional().describe('dispatch only: instances at once, 1–16.'),
      join: z.enum(['all', 'first']).optional(),
    },
    readOnly: false,
    run: (ctx, a) =>
      mutate(ctx, str(a, 'file'), (doc) => {
        const { file: _f, workflow: wf, ...spec } = a;
        const r = connect(doc, wf as string | undefined, spec as unknown as ConnectSpec);
        const c = wfOf(doc, wf as string | undefined).connections.find((x) => x.id === r.id)!;
        const added = r.notes.length ? `; ${r.notes.map((n) => n.replace(/\.$/, '')).join('; ').replace(/^A/, 'a')}` : '';
        return { did: `Connected ${endText(c.from)} → ${endText(c.to)} (${c.kind}, id "${r.id}")${added}.`, connection: r.id, notes: r.notes };
      }),
  },
  {
    name: 'disconnect',
    title: 'Remove a connection',
    description: 'Remove a connection by id, or by from and to ("step" matches any port).',
    input: {
      file,
      workflow,
      id: z.string().optional().describe('Connection id ("c3").'),
      connection: z.string().optional().describe('Same as id (older name).'),
      from: z.string().optional(),
      to: z.string().optional(),
    },
    readOnly: false,
    run: (ctx, a) =>
      mutate(ctx, str(a, 'file'), (doc) => {
        const cid = opt<string>(a, 'id') ?? opt<string>(a, 'connection');
        const [id] = disconnect(doc, opt(a, 'workflow'), { ...(cid ? { connection: cid } : {}), ...(a.from ? { from: str(a, 'from') } : {}), ...(a.to ? { to: str(a, 'to') } : {}) });
        return { did: `Removed connection "${id}".` };
      }),
  },
  {
    name: 'set_loop',
    title: 'Make or tune a loop',
    description:
      'Make a connection a loop with maxAttempts (and optional onExhausted; null clears it), or add a loop from → to. A loop must start at a check "fail" port or a gate decision, ' +
      'and goes back into the input the step already does its work from (e.g. "code.request"); the report or the reviewer\'s words go along as feedback, so no extra "feedback" input is needed.',
    input: {
      file,
      workflow,
      id: z.string().optional().describe('Connection id to turn into a loop.'),
      connection: z.string().optional().describe('Same as id (older name).'),
      from: z.string().optional(),
      to: z.string().optional(),
      maxAttempts: z.number().int().describe('1–20, or up to 100 with maxTokens.'),
      onExhausted: z.string().nullable().optional(),
      maxTokens: z.number().int().nullable().optional().describe('Token budget (1,000–100,000,000) for what the steps the loop runs over spend; once spent it goes back no more. null clears it.'),
    },
    readOnly: false,
    run: (ctx, a) =>
      mutate(ctx, str(a, 'file'), (doc) => {
        const cid = opt<string>(a, 'id') ?? opt<string>(a, 'connection');
        const r = setLoop(doc, opt(a, 'workflow'), {
          ...(cid ? { connection: cid } : {}),
          ...(a.from ? { from: str(a, 'from') } : {}),
          ...(a.to ? { to: str(a, 'to') } : {}),
          maxAttempts: a.maxAttempts as number,
          ...(a.onExhausted !== undefined ? { onExhausted: a.onExhausted as string | null } : {}),
          ...(a.maxTokens !== undefined ? { maxTokens: a.maxTokens as number | null } : {}),
        });
        return { did: `Loop "${r.id}" allows ${String(a.maxAttempts)} attempts.`, connection: r.id, notes: r.notes };
      }),
  },
  {
    name: 'validate',
    title: 'Validate',
    description: 'Every rule the CLI checks (`flowbench validate --json`): diagnostics with rule id, level, message and where. valid = no errors (warnings still compile).',
    input: { file },
    readOnly: true,
    run: (ctx, a) => {
      const { doc } = storeOf(ctx).read(pathOf(ctx, str(a, 'file')));
      const diags = validate(doc);
      return { ok: true, ...checks(diags), details: diags };
    },
  },
  {
    name: 'compile_preview',
    title: 'Compile preview',
    description:
      'Compile in memory (nothing written), the same as `flowbench compile`. Returns {hash (tree hash, = the CLI\'s), sourceHash, files: [{path, target? (where it lands in a dressed repo), bytes, policy}], content?: {<path>: text}}. ' +
      'content: paths from files whose text to return, e.g. ["payload/flowbench/jobs/main/code.md", "payload/claude/skills/main-run/SKILL.md"]. Errors → ok false with the diagnostics.',
    input: { file, content: z.array(z.string()).optional().describe('Harness paths (as listed) whose content to return.') },
    readOnly: true,
    run: (ctx, a) => {
      const { doc } = storeOf(ctx).read(pathOf(ctx, str(a, 'file')));
      const res = compile(doc, { kit: KIT, compilerVersion: COMPILER_VERSION });
      if (!res.ok || !res.tree) return { ok: false, error: 'The workflow has errors, so it does not compile. Fix them first.', ...checks(res.diagnostics) };
      const t = res.tree;
      const want = (a.content as string[] | undefined) ?? [];
      const byPath = new Map(t.files.map((f) => [f.path, f]));
      const missing = want.filter((p) => !byPath.has(p));
      if (missing.length) throw new ToolError(`No compiled file ${missing.map((m) => `"${m}"`).join(', ')}. Pick paths from the file list.`, t.files.map((f) => f.path));
      return {
        ok: true,
        hash: t.hash,
        sourceHash: t.sourceHash,
        files: t.files.map((f) => ({ path: f.path, ...(f.target ? { target: f.target } : {}), bytes: Buffer.byteLength(f.content), policy: f.policy })),
        ...(want.length ? { content: Object.fromEntries(want.map((p) => [p, byPath.get(p)!.content])) } : {}),
        ...checks(res.diagnostics),
      };
    },
  },
  {
    name: 'explain_rule',
    title: 'Explain a rule',
    description: 'What a diagnostic\'s rule id (F1, C22, S0…) checks, why, and how to fix it with these tools.',
    input: { id: z.string().describe('Rule id, e.g. "C22".') },
    readOnly: true,
    run: (_ctx, a) => ({ ok: true, ...explainRule(str(a, 'id')) }),
  },
  {
    name: 'diff',
    title: 'Diff two harnesses',
    description: 'What changes in the compiled harness from against (a workflow.json or a harness folder from `flowbench compile`) to file, as `flowbench diff <against> <file>`: + added, ~ changed, - removed.',
    input: { file, against: z.string().describe('A workflow.json or a compiled harness folder.') },
    readOnly: true,
    run: (ctx, a) => {
      const before = loadTree(pathOf(ctx, str(a, 'against')));
      if (!before.ok) return { ok: false, error: `${str(a, 'against')} does not compile.`, ...checks(before.diagnostics) };
      const after = loadTree(pathOf(ctx, str(a, 'file')));
      if (!after.ok) return { ok: false, error: `${str(a, 'file')} does not compile.`, ...checks(after.diagnostics) };
      const d = diffTrees(before.tree, after.tree);
      return { ok: true, same: d.same, summary: d.summary, changes: d.entries.map((e) => `${e.mark} ${e.path}${e.target ? ` → ${e.target}` : ''}`) };
    },
  },
];

const allDiagnostics = z
  .boolean()
  .optional()
  .describe('Return every diagnostic; default only the ones this edit made new or changed (errors/warnings are always totals).');
for (const t of TOOLS) if (!t.readOnly) t.input = { ...t.input, allDiagnostics };

/** Runs one tool by name; a refusal is a result, never a throw. */
export function callTool(ctx: Ctx, name: string, args: Record<string, unknown> = {}): ToolResult {
  const t = TOOLS.find((x) => x.name === name);
  if (!t) return { ok: false, error: `There is no tool "${name}".`, validNames: TOOLS.map((x) => x.name) };
  try {
    return t.run(t.readOnly ? ctx : { ...ctx, allDiagnostics: args.allDiagnostics === true }, args);
  } catch (e) {
    return refuse(e);
  }
}
