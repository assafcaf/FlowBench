/**
 * A new workflow, the one shape the app and the MCP tools both make (ux-research F1):
 *
 * - one people start (a Trigger "on: manual", a slash command): Trigger → End joined by a
 *   hand-off of what the Trigger takes (default the port "request", typed "request" when the
 *   Library has that artifact type), so a block put on that wire is wired at once;
 * - one that only runs as a block (a "called" Trigger): Trigger → End joined by an After
 *   (order only), so the block has no ports until the workflow says what it takes and gives;
 * - one that runs as a block and is made on a wire (`through`): its Trigger takes what the wire
 *   carries and hands it to its End (a hand-off), so the block takes and gives it and goes on
 *   the wire wired at once.
 *
 * Pure; `addWorkflow` mutates the draft it is given.
 */
import type { Port, Slug, Step, Workflow, WorkflowFile } from '@flowbench/schema';
import { slugify, uniqueName } from './names.js';

export interface NewWorkflowOpts {
  id: Slug;
  name: string;
  description?: string;
  /** People start it (a manual Trigger with a slash command); default false: it runs as a block. */
  started?: boolean;
  /** Slash command of a started Trigger; default the id, made unique among the file's commands. */
  command?: Slug;
  argumentHint?: string;
  /** What the Trigger hands on. A started workflow defaults to "request". */
  input?: Port;
  /** A called workflow whose End gives back `input` (Trigger → End by a hand-off of it). */
  through?: boolean;
}

/** Slash commands of the Triggers people start, so a new one can be made unique. */
export const startedCommands = (doc: WorkflowFile): string[] =>
  doc.workflows.flatMap((w) => w.steps.flatMap((s) => (s.kind === 'trigger' && s.on !== 'called' ? [s.command ?? s.id] : [])));

/** The port a started workflow's Trigger hands to its End when no input is given. */
export function requestPort(doc: WorkflowFile): Port {
  return { name: 'request', ...(doc.library.artifacts.some((a) => a.name === 'request') ? { artifact: 'request' } : {}) };
}

/** A new workflow's Trigger and End, joined (see the file comment). Not added to `doc`. */
export function newWorkflow(doc: WorkflowFile, o: NewWorkflowOpts): Workflow {
  const input = o.input ?? (o.started ? requestPort(doc) : undefined);
  const trigger: Step = o.started
    ? {
        id: 'start',
        kind: 'trigger',
        name: 'Start',
        on: 'manual',
        command: o.command ?? uniqueName(o.id, startedCommands(doc)),
        ...(o.argumentHint ? { argumentHint: o.argumentHint } : {}),
        outputs: input ? [{ ...input }] : [],
      }
    : { id: 'start', kind: 'trigger', name: 'Start', on: 'called', outputs: input ? [{ ...input }] : [] };
  const joined = o.started || o.through ? input : undefined;
  return {
    id: o.id,
    name: o.name,
    description: o.description ?? '',
    steps: [trigger, { id: 'done', kind: 'end', name: 'Done', inputs: joined ? [{ ...joined }] : [] }],
    connections: [
      joined
        ? { id: 'start-done', kind: 'handoff', from: { step: 'start', port: joined.name }, to: { step: 'done', port: joined.name } }
        : { id: 'start-done', kind: 'after', from: { step: 'start' }, to: { step: 'done' } },
    ],
  };
}

/** Adds a new workflow (newWorkflow) to the file; its id comes from the name, made unique,
 *  unless given. Returns the id. The caller refuses a taken id it passes. */
export function addWorkflow(doc: WorkflowFile, o: Omit<NewWorkflowOpts, 'id'> & { id?: Slug }): Slug {
  const id = o.id ?? uniqueName(slugify(o.name, 'flow'), doc.workflows.map((w) => w.id));
  doc.workflows.push(newWorkflow(doc, { ...o, id }));
  return id;
}
