/**
 * Recorded ACP transcripts (ADR-0051 item 3): what a real agent sent the engine in one turn, kept
 * as it came off the wire, so the engine's reading of it (`Story`, the turn's tokens and model) is
 * proven on real sessions, not only on hand-written ones. A transcript holds the agent's own
 * messages only: its `session/update` notifications in order and its answer to the prompt.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Story, modelsOf, ranOn, tokensOf, type ModelUse, type Report } from '../src/index.js';

export const TRANSCRIPTS = join(import.meta.dirname, 'transcripts');

export interface Transcript {
  /** The harness that answered (claude, codex, pi). */
  harness: string;
  /** The adapter and its version, as its `initialize` answer named it. */
  agent: string;
  recordedAt: string;
  /** The model option's value when the turn began (what the session says before anything ran). */
  option?: unknown;
  /** Whether the step chose a model (the recorder never does: it records what the harness reports by itself). */
  chosen: boolean;
  updates: unknown[];
  answer: unknown;
}

/** What the engine makes of one transcript: the story it records and how the turn ended. */
export interface Folded {
  reports: Report[];
  last: string;
  tokens?: { input: number; output: number; cacheRead?: number; cacheWrite?: number };
  model?: string;
  models: ModelUse[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The engine's reading of a transcript, as the runner reads a live turn. */
export function fold(t: Transcript): Folded {
  const story = new Story();
  const reports: Report[] = [];
  for (const u of t.updates) reports.push(...story.take(u));
  reports.push(...story.end());
  const answer = isObj(t.answer) ? t.answer : {};
  const models = modelsOf(answer['_meta']);
  const tokens = tokensOf(answer['usage']);
  const model = ranOn(models, story.model(), t.option, t.chosen);
  return { reports, last: story.last(), ...(tokens !== undefined ? { tokens } : {}), ...(model !== undefined ? { model } : {}), models };
}

/** Every recorded transcript in the folder, by file name (`<harness>-<what>.json`). */
export function transcripts(): Array<{ name: string; t: Transcript }> {
  return readdirSync(TRANSCRIPTS)
    .filter((f) => f.endsWith('.json') && !f.endsWith('.folded.json'))
    .sort()
    .map((f) => ({ name: f.replace(/\.json$/, ''), t: JSON.parse(readFileSync(join(TRANSCRIPTS, f), 'utf8')) as Transcript }));
}
