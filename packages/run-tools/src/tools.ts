/**
 * The run talk's tools (ADR-0060): the orchestrator reads the run's pace, sets one control, or
 * undoes one, as the person who said it. Each control the run cannot take comes back with the
 * engine's reason, which names the way that does exist. A refusal is an answer, never a throw.
 * Nothing here reaches the run's agents: a control changes when steps start, never what runs.
 */
import { randomUUID } from 'node:crypto';
import { ControlChange, check, type EngineEvent } from '@flowbench/contracts';
import { controlWords } from '@flowbench/engine';
import { z } from 'zod';
import type { Runs } from './gateway.js';
import { paceOf, stateOf } from './pace.js';

/** What a tool answers: `ok`, and whatever else it says. A refusal is `ok: false` with `refused`. */
export interface ToolAnswer {
  ok: boolean;
  [k: string]: unknown;
}

export interface RunTool {
  name: string;
  title: string;
  description: string;
  input: z.ZodRawShape;
  readOnly: boolean;
}

/** What the orchestrator says when the person asks for anything outside the controls (ADR-0060 items 3 and 4). */
export const OUTSIDE = 'A run talk sets only the pace: at most N at once (up to the workflow\'s own limit), pause or resume new starts, hold or release a copy, and priority. To change what the run does (its steps, prompts, agents, limits), publish a new version and Continue the run on it; to end the work, Stop it.';

export const TOOLS: readonly RunTool[] = [
  {
    name: 'run_pace',
    title: 'Read the run\'s pace',
    description: 'The controls in force (each with the seq to undo it), every fan-out step with the most its workflow runs at once and how many work now, and every copy, named as a hold names it. Read it before you set or undo a control.',
    input: {},
    readOnly: true,
  },
  {
    name: 'set_run_control',
    title: 'Set a run control',
    description: `Set one control on this run, as the person asked in their words; it is in force at once. cap: at most "at" at once for the whole run, or for one fan-out "step" ("<workflow id>.<step id>" from run_pace), never above the workflow's own limit; "at": null takes the cap off. pause: "paused" true stops new starts (running steps finish), false resumes. hold: "copy" (from run_pace) waits until released ("held" false). priority: high, normal or low, for the next free slot on the machine. ${OUTSIDE}`,
    input: { change: ControlChange },
    readOnly: false,
  },
  {
    name: 'undo_run_control',
    title: 'Undo a run control',
    description: 'Undo the control set at "seq" (from run_pace): what it replaced is back in force at once. An undo is itself recorded; to change it again, set the control anew.',
    input: { seq: z.number().int().positive() },
    readOnly: false,
  },
];

export interface ToolOptions {
  runs: Runs;
  /** A fresh idempotency key per command (default: a random UUID). */
  newKey?: () => string;
}

/** Run one tool by name. */
export async function runTool(o: ToolOptions, name: string, args: Record<string, unknown>): Promise<ToolAnswer> {
  switch (name) {
    case 'run_pace': {
      const events = await o.runs.events();
      if (!events.ok) return { ok: false, refused: events.error.message, code: events.error.code };
      return { ok: true, ...paceOf(stateOf(events.value)) };
    }
    case 'set_run_control': {
      const c = check(z.strictObject({ change: ControlChange }), args);
      if (!c.ok) return { ok: false, refused: `That is not a control: ${c.error.message}. ${OUTSIDE}` };
      return send(o, { change: c.value.change });
    }
    case 'undo_run_control': {
      const c = check(z.strictObject({ seq: z.number().int().positive() }), args);
      if (!c.ok) return { ok: false, refused: `Name the control to undo by its seq from run_pace: ${c.error.message}.` };
      return send(o, { undo: c.value.seq });
    }
    default:
      return { ok: false, refused: `There is no tool "${name}".`, validNames: TOOLS.map((t) => t.name) };
  }
}

/** Send one control, then say back what stands now, from the run's own log. */
async function send(o: ToolOptions, body: { change: ControlChange } | { undo: number }): Promise<ToolAnswer> {
  const sent = await o.runs.control(body, (o.newKey ?? randomUUID)());
  if (!sent.ok) return { ok: false, refused: sent.error.message, code: sent.error.code };
  const events = await o.runs.events();
  if (!events.ok) return { ok: true, set: 'The control was recorded; the run could not be read back.', note: events.error.message };
  const set = lastControl(events.value);
  const s = stateOf(events.value);
  if (set === undefined) return { ok: true, set: 'The control was recorded.', pace: paceOf(s) };
  const words = controlWords(set.change, s.plan);
  return { ok: true, set: set.undoes !== undefined ? `Undone: ${words} now` : words, seq: set.seq, inForce: paceOf(s).inForce };
}

function lastControl(events: readonly EngineEvent[]): Extract<EngineEvent, { type: 'RunControlled' }> | undefined {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const e = events[i];
    if (e?.type === 'RunControlled') return e;
  }
  return undefined;
}
