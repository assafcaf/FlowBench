/**
 * Imported runs, `import/0` (docs/cutover-spec.md §6, "Converting old runs"): a run the retired studio engine made,
 * carried into the engine's store as what it is: a record of the past, read only. A PROPOSAL for
 * the engine and the Gateway (P4): nothing here is an engine event yet, and `EngineEventBody` is
 * not changed (ADR-0012: stored events change only by adding, and adding is the engine owner's
 * call).
 *
 * Why not engine events: an old run has no plan hash, no harness sha256, no base commit and no
 * effect ids, so a `RunStarted` or an `InstanceDone` made for it would be invented, and the engine's
 * fold would place it as a run it could resume (CONV2). An imported run is instead one
 * `RunImported` fact (everything the old run's files prove, and a list of what they do not) and
 * its transcript in `ImportedLines` chunks after it.
 */
import { z } from 'zod';
import { check, fail, ok, sameMajor, type Result } from './envelope.js';
import { RunId } from './engine-api.js';
import { RunPlanSchema } from './runplan.js';

// 0.1: the run plan an import carries may pin tool servers (ADR-0047). A part written at import/0 stays readable.
// 0.2: the run plan may carry an agent brief's `again` (engine/1.6, QA P9).
export const IMPORT_CONTRACT = 'import/0.2';

/** Bounds of an imported run (rule R5). Each is an assumption in docs/assumptions.md (IM rows). */
export const IMPORT_LIMITS = {
  /** IM3: step rows of one run (keys of every nested workflow and copy). */
  steps: 5000,
  /** IM3: needs items, open and answered. */
  items: 5000,
  /** IM4: transcript lines kept; the newest are kept and the rest named in `lost`. */
  lines: 5000,
  /** IM4: lines in one `ImportedLines` chunk. */
  chunk: 500,
  /** IM5: characters of one text (a line, a question, a note); longer is cut and said so. */
  textChars: 8192,
  /** Entries in `lost`. */
  lost: 100,
} as const;

const text = z.string().max(IMPORT_LIMITS.textChars);
const word = z.string().min(1).max(512);
const at = z.iso.datetime({ offset: true });
const StepStatus = z.enum(['start', 'done', 'failed', 'rejected', 'blocked', 'skip']);

/** A step as the old run folder left it. */
export const ImportedStep = z.strictObject({
  key: word,
  name: word,
  kind: word,
  depth: z.number().int().nonnegative(),
  status: StepStatus.optional(),
  startedAt: at.optional(),
  endedAt: at.optional(),
  gate: z.strictObject({ decision: word, comment: text.optional() }).optional(),
  tries: z.strictObject({ k: z.number().int().positive(), max: z.number().int().positive(), loop: word }).optional(),
});
export type ImportedStep = z.infer<typeof ImportedStep>;

/** A question the old run asked, and its answer when it had one. Nobody can answer it now. */
export const ImportedItem = z.strictObject({
  id: word,
  kind: z.enum(['gate', 'halt', 'question', 'permission']),
  key: word.optional(),
  step: word.optional(),
  question: text,
  answers: z.array(z.strictObject({ id: word, label: word })).max(100),
  since: at,
  answered: z.strictObject({ answer: word, label: word, comment: text.optional(), at, by: z.enum(['you', 'elsewhere']) }).optional(),
});
export type ImportedItem = z.infer<typeof ImportedItem>;

/** A transcript line as the old record kept it, with only the words it showed. */
export const ImportedLine = z.strictObject({
  at,
  kind: z.enum(['text', 'thought', 'tool', 'notice', 'you', 'milestone']),
  text,
  ok: z.boolean().optional(),
  tool: word.optional(),
  lane: word.optional(),
  by: word.optional(),
});
export type ImportedLine = z.infer<typeof ImportedLine>;

const Tokens = z.strictObject({
  input: z.number().nonnegative(),
  output: z.number().nonnegative(),
  cacheRead: z.number().nonnegative().optional(),
  cacheWrite: z.number().nonnegative().optional(),
  total: z.number().nonnegative(),
});

/** How the old run ended, as its own files say: `unfinished` is a run they left neither ended nor given up. */
export const ImportedEnd = z.enum(['done', 'failed', 'abandoned', 'unfinished']);
export type ImportedEnd = z.infer<typeof ImportedEnd>;

export const RunImported = z.strictObject({
  type: z.literal('RunImported'),
  // any import/0.x wrote a part every import/0 reads (ADR-0055); the writer names its own
  contract: sameMajor(IMPORT_CONTRACT),
  /** The engine's id for it (`imported-…`, CONV4). */
  runId: RunId,
  /** Where it came from: a studio record (`.flowbench/runs/<rid>.json`) or a run folder alone (`.work/runs/<id>/`). */
  from: z.strictObject({ kind: z.enum(['studio', 'folder']), rid: word, runId: word, folder: z.string().min(1).max(4096) }),
  /** The repository as `FLOWBENCH_ENGINE_REPOS` names the folder; absent when it names none. */
  repo: word.optional(),
  workflow: word,
  workflowId: word,
  command: z.string().max(512),
  project: word.optional(),
  version: z.number().int().positive().optional(),
  harnessHash: word.optional(),
  title: text.optional(),
  request: text.optional(),
  n: z.number().int().positive().optional(),
  /** The run's `definition.json` compiled by today's compiler; when it does not compile, why (never a plan made up). */
  plan: z.union([z.strictObject({ compiled: z.literal(true), plan: RunPlanSchema }), z.strictObject({ compiled: z.literal(false), why: text })]),
  startedAt: at,
  endedAt: at.optional(),
  end: ImportedEnd,
  result: text.optional(),
  note: text.optional(),
  branch: word.optional(),
  steps: z.array(ImportedStep).max(IMPORT_LIMITS.steps),
  items: z.array(ImportedItem).max(IMPORT_LIMITS.items),
  costUsd: z.number().nonnegative().optional(),
  tokens: Tokens.optional(),
  restartOf: word.optional(),
  restartedAs: word.optional(),
  continues: word.optional(),
  continuedAs: word.optional(),
  /** Transcript lines that follow in `ImportedLines` chunks. */
  lines: z.number().int().nonnegative().max(IMPORT_LIMITS.lines),
  /** What the old files held that is not carried, in words (CONV6). */
  lost: z.array(text).max(IMPORT_LIMITS.lost),
});
export type RunImported = z.infer<typeof RunImported>;

/** The next transcript lines: `from` is the index of the first. */
export const ImportedLines = z.strictObject({
  type: z.literal('ImportedLines'),
  from: z.number().int().nonnegative(),
  lines: z.array(ImportedLine).min(1).max(IMPORT_LIMITS.chunk),
});
export type ImportedLines = z.infer<typeof ImportedLines>;

export const ImportedEventBody = z.discriminatedUnion('type', [RunImported, ImportedLines]);
export type ImportedEventBody = z.infer<typeof ImportedEventBody>;
export type ImportedEvent = ImportedEventBody & { seq: number; at: string };

const Place = z.strictObject({ seq: z.number().int().positive(), at });

/** Whether a log line is an imported run's first line (a run page folds it with `importedView`, never `RunFold`). */
export const isImportedStart = (line: unknown): boolean => typeof line === 'object' && line !== null && (line as { type?: unknown }).type === 'RunImported';

/**
 * An imported run's log, proven whole (CONV3): `RunImported` first at seq 1, then its lines in
 * order with no gap or repeat, exactly as many as it said, and nothing else after.
 */
export function checkImported(log: readonly unknown[]): Result<{ run: RunImported; lines: ImportedLine[] }> {
  if (log.length === 0) return fail('invalid', 'An imported run has no lines.');
  let run: RunImported | undefined;
  const lines: ImportedLine[] = [];
  for (const [i, raw] of log.entries()) {
    if (typeof raw !== 'object' || raw === null) return fail('invalid', `Line ${String(i + 1)} is not an object.`);
    const { seq, at: when, ...body } = raw as Record<string, unknown>;
    const place = check(Place, { seq, at: when });
    if (!place.ok) return place;
    if (place.value.seq !== i + 1) return fail('invalid', `Line ${String(i + 1)} has seq ${String(place.value.seq)}.`);
    const b = check(ImportedEventBody, body);
    if (!b.ok) return b;
    if (i === 0) {
      if (b.value.type !== 'RunImported') return fail('invalid', `An imported run starts with RunImported, not ${b.value.type}.`);
      run = b.value;
      continue;
    }
    if (b.value.type !== 'ImportedLines') return fail('invalid', `Line ${String(i + 1)}: RunImported comes once, first.`);
    if (b.value.from !== lines.length) return fail('invalid', `Line ${String(i + 1)} starts at transcript line ${String(b.value.from)}, not ${String(lines.length)}.`);
    lines.push(...b.value.lines);
    if (run !== undefined && lines.length > run.lines) return fail('invalid', `The run said ${String(run.lines)} transcript lines; more came.`);
  }
  if (run === undefined) return fail('invalid', 'An imported run starts with RunImported.');
  if (lines.length !== run.lines) return fail('invalid', `The run said ${String(run.lines)} transcript lines; ${String(lines.length)} came.`);
  return ok({ run, lines });
}

/**
 * `POST /v1/runs/import` (Gateway, proposed), and the engine's import route behind it: one part
 * of an imported run's log, at most the body bound. Part 1 holds `RunImported`; the run is shown
 * once its last part is in (`last`). The key of each part is `import:<runId>:<from>`, so sending
 * the same part again changes nothing.
 */
export const ImportPart = z.strictObject({
  runId: RunId,
  /** The seq of the first event in this part (1 for the part with RunImported). */
  from: z.number().int().positive(),
  events: z.array(ImportedEventBody).min(1).max(1 + IMPORT_LIMITS.lines / IMPORT_LIMITS.chunk),
  last: z.boolean(),
}).meta({ direction: 'command' });
export type ImportPart = z.infer<typeof ImportPart>;

/** What a part answers: the run and the seq of the last event the engine holds for it. */
export const ImportAnswer = z.strictObject({ runId: RunId, seq: z.number().int().nonnegative() });
export type ImportAnswer = z.infer<typeof ImportAnswer>;

/** The refusal every command to an imported run gets (CONV5). */
export const IMPORTED_READ_ONLY = 'This run was made by the old engine and imported to be read: nothing can resume, answer or stop it. Start it again to run it now.';
