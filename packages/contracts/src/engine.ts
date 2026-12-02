/**
 * The engine's contract, `engine/1` (docs/engine-spec.md): what a client may ask the engine
 * (commands, queries), what the engine records (events), and what it asks its workers to do
 * (effects, each answered by one result event).
 *
 * Identity (one serializer, @flowbench/engine ids.ts):
 * - a scope is one running copy of a workflow: `main`, a nested block `main/build`, a copy
 *   `main/build#2`, a copy inside a copy `main/build#2/tests#1`;
 * - an instance is one step in a scope: `main/build#2:implement`, an item of it `…:implement#3`.
 */
import { z } from 'zod';
import { check, fail, ok, type Result } from './envelope.js';
import { PLAN_LIMITS, RunPlanSchema } from './runplan.js';

export const ENGINE_CONTRACT = 'engine/1.0';

export type ScopeId = string;
export type InstanceId = string;

/* ─────────── commands ─────────── */

export const StartRun = z.object({
  runId: z.string().min(1),
  /** The compiled run plan the run is pinned to (flowbench.runplan/v1), frozen into the log. Its references are proven by `checkRunPlan`. */
  plan: RunPlanSchema,
  /** The hash of the definition the plan was compiled from, and its version label when it has one. */
  versionHash: z.string().min(1),
  version: z.number().int().positive().optional(),
  /** The root workflow it runs. */
  workflow: z.string().min(1),
  inputs: z.record(z.string(), z.string()).default({}),
  /** Repository values a brief names (`{param:<name>}`), resolved by Repos before the start. */
  params: z.record(z.string(), z.string()).default({}),
});
export type StartRun = z.infer<typeof StartRun>;
/** A start command as a caller writes it: inputs and params may be left out (they default to none). */
export type StartRunInput = z.input<typeof StartRun>;

export const Answer = z.object({ item: z.string().min(1), answer: z.string().min(1), comment: z.string().optional() });
export type Answer = z.infer<typeof Answer>;

export const Retry = z.object({ inst: z.string().min(1), note: z.string().optional() });
export type Retry = z.infer<typeof Retry>;

/** Words for an agent while it works (steering); refused when it is not working. */
export const Message = z.object({ inst: z.string().min(1), text: z.string().min(1) });
export type Message = z.infer<typeof Message>;

export const Stop = z.object({});
export const Resume = z.object({});

export const EngineCommands = { start: StartRun, answer: Answer, retry: Retry, message: Message, stop: Stop, resume: Resume } as const;

/* ─────────── effects: what the engine asks a worker to do ─────────── */

const str = z.string();
const nonEmpty = z.string().min(1);
const inst = nonEmpty;
const hashes = z.record(z.string(), z.string().nullable());
const tokens = z.strictObject({ input: z.number().int().nonnegative(), output: z.number().int().nonnegative() });

/** A capability a step needs (a tracker, …): the engine gives the agent the servers its repository picked. */
export const Need = z.strictObject({ capability: nonEmpty, optional: z.boolean() });
export type Need = z.infer<typeof Need>;

export const EffectInput = z.discriminatedUnion('kind', [
  /** Commit the run checkout (before a step that works in its own worktree). */
  z.strictObject({ kind: z.literal('commit'), message: nonEmpty }),
  /** A git worktree for an instance; answers its folder and branch. */
  z.strictObject({ kind: z.literal('worktree'), inst }),
  /** The outputs as they are now (content hashes, null = missing), where the instance works. */
  z.strictObject({ kind: z.literal('snapshot'), inst, paths: z.array(nonEmpty), cwd: nonEmpty.optional() }),
  /** One agent turn: a new session from `prompt`, or the session `session` told `say`. */
  z.strictObject({
    kind: z.literal('turn'),
    inst,
    agent: nonEmpty,
    step: nonEmpty,
    fresh: z.boolean(),
    prompt: str,
    say: str.optional(),
    session: nonEmpty.optional(),
    item: str.optional(),
    needs: z.array(Need).optional(),
    outputs: z.array(nonEmpty),
    cwd: nonEmpty.optional(),
  }),
  /** A check that proves an agent's outputs, run where it worked. */
  z.strictObject({ kind: z.literal('check'), inst, name: nonEmpty, script: nonEmpty, args: z.array(str), cwd: nonEmpty.optional() }),
  /** A script or check step. */
  z.strictObject({
    kind: z.literal('script'),
    inst,
    script: nonEmpty,
    args: z.array(str),
    timeout: z.number().int().positive().optional(),
    stdout: nonEmpty.optional(),
    check: z.boolean(),
    report: nonEmpty.optional(),
    try: z.number().int().positive(),
  }),
  /** An item list, one line per item: the worker reads at most `max` + 1 lines, so a list over the limit is seen as one. */
  z.strictObject({ kind: z.literal('list'), inst, list: nonEmpty, match: nonEmpty.optional(), max: z.number().int().positive().max(PLAN_LIMITS.items) }),
  /** Files a nested workflow or copy starts from. */
  z.strictObject({ kind: z.literal('files'), inst, copy: z.array(z.strictObject({ from: nonEmpty, to: nonEmpty })), write: z.array(z.strictObject({ to: nonEmpty, text: str })) }),
  /** Commit an instance's work in its worktree; answers its branch. */
  z.strictObject({ kind: z.literal('save'), inst, message: nonEmpty, cwd: nonEmpty }),
  /** Merge instances' branches into the run branch. */
  z.strictObject({ kind: z.literal('integrate'), inst, branches: z.array(nonEmpty).min(1) }),
  /** Merge what each copy wrote (`tpl` with `{n}`) into the block's output, in copy order, each under its item. */
  z.strictObject({ kind: z.literal('gather'), inst, out: nonEmpty, tpl: nonEmpty, copies: z.array(z.strictObject({ n: z.number().int().positive(), line: str.optional() })).min(1) }),
  /** What the repository holds as the run ends. */
  z.strictObject({ kind: z.literal('work') }),
]);
export type EffectInput = z.infer<typeof EffectInput>;
export type EffectKind = EffectInput['kind'];

export const EffectResult = z.union([
  z.strictObject({ kind: z.literal('commit') }),
  z.strictObject({ kind: z.literal('worktree'), dir: nonEmpty, branch: nonEmpty }),
  z.strictObject({ kind: z.literal('snapshot'), hashes }),
  z.strictObject({ kind: z.literal('turn'), stopReason: nonEmpty, last: str, session: nonEmpty.optional(), error: nonEmpty.optional(), hashes, tokens: tokens.optional() }),
  z.strictObject({ kind: z.literal('check'), passed: z.boolean(), output: str }),
  z.strictObject({ kind: z.literal('script'), passed: z.boolean(), output: str, report: str.optional() }),
  z.strictObject({ kind: z.literal('list'), lines: z.array(str).max(PLAN_LIMITS.items + 1).nullable() }),
  z.strictObject({ kind: z.literal('files') }),
  z.strictObject({ kind: z.literal('save'), branch: nonEmpty.nullable() }),
  z.strictObject({ kind: z.literal('integrate'), ok: z.literal(true) }),
  z.strictObject({ kind: z.literal('integrate'), ok: z.literal(false), branch: nonEmpty, files: z.array(nonEmpty) }),
  z.strictObject({ kind: z.literal('gather'), ok: z.boolean(), error: nonEmpty.optional() }),
  z.strictObject({ kind: z.literal('work'), branch: nonEmpty.optional(), commits: z.number().int().nonnegative().optional(), dirty: z.number().int().nonnegative() }),
]);
export type EffectResult = z.infer<typeof EffectResult>;

/**
 * A worker's result, proven against the effect it answers: the right shape, and the same kind.
 * A result that is not is the worker's fault, recorded as the effect failing, never trusted.
 */
export function checkResult(input: EffectInput, result: unknown): Result<EffectResult> {
  const r = check(EffectResult, result);
  if (!r.ok) return r;
  if (r.value.kind !== input.kind) return fail('invalid', `A ${input.kind} effect was answered with a ${r.value.kind} result.`);
  return r;
}

/**
 * What a worker reports while an effect is under way: the run page's live story. It never changes
 * what the engine decides, except a permission, which is a question to the person inside a turn.
 */
export const Progress = z.discriminatedUnion('kind', [
  /** The agent session the turn runs in (known before it ends). */
  z.strictObject({ kind: z.literal('session'), session: nonEmpty }),
  z.strictObject({ kind: z.literal('text'), text: str, thought: z.boolean().optional() }),
  z.strictObject({ kind: z.literal('tool'), name: nonEmpty, ok: z.boolean().optional(), tool: str.optional(), act: str.optional(), paths: z.array(str).optional(), error: str.optional() }),
  /** How full its context is, and tokens so far (its harness's own count). */
  z.strictObject({ kind: z.literal('usage'), used: z.number().nonnegative().optional(), size: z.number().nonnegative().optional(), tokens: tokens.optional() }),
  z.strictObject({ kind: z.literal('plan'), entries: z.array(z.strictObject({ content: str, status: str })) }),
  /** The agent asks to use a tool: an item for the person; their answer goes back into the turn. */
  z.strictObject({ kind: z.literal('permission'), item: nonEmpty, title: nonEmpty, detail: str.optional(), options: z.array(z.strictObject({ id: nonEmpty, label: nonEmpty, kind: str.optional() })).min(1) }),
  z.strictObject({ kind: z.literal('notice'), text: str }),
]);
export type Progress = z.infer<typeof Progress>;

/* ─────────── events ─────────── */

const Copy = z.strictObject({ id: nonEmpty, n: z.number().int().positive(), line: str.optional(), list: nonEmpty.optional(), own: nonEmpty.optional() });
const params = z.record(z.string(), z.string());

export const EngineEventBody = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('RunStarted'), runId: nonEmpty, plan: RunPlanSchema, versionHash: nonEmpty, version: z.number().int().positive().optional(), workflow: nonEmpty, inputs: params, params }),
  z.strictObject({ type: z.literal('ScopeOpened'), scope: nonEmpty, workflow: nonEmpty, parent: inst.optional(), copy: Copy.optional() }),
  z.strictObject({ type: z.literal('StepSkipped'), inst }),
  z.strictObject({ type: z.literal('InstanceReady'), inst, attempt: z.number().int().positive(), line: str.optional() }),
  z.strictObject({ type: z.literal('WaitingForSlot'), inst, group: nonEmpty, max: z.number().int().positive() }),
  z.strictObject({ type: z.literal('SlotTaken'), inst, group: nonEmpty }),
  z.strictObject({ type: z.literal('SlotGiven'), inst, group: nonEmpty }),
  z.strictObject({ type: z.literal('EffectRequested'), id: nonEmpty, inst: inst.optional(), input: EffectInput }),
  z.strictObject({ type: z.literal('EffectDone'), id: nonEmpty, result: EffectResult }),
  /** The worker could not do it (not the step's failure: the platform's). */
  z.strictObject({ type: z.literal('EffectFailed'), id: nonEmpty, error: nonEmpty }),
  z.strictObject({ type: z.literal('EffectProgress'), id: nonEmpty, progress: Progress }),
  /** The person's words for a working agent, recorded before they are handed to it. */
  z.strictObject({ type: z.literal('Messaged'), inst, text: nonEmpty, by: nonEmpty.optional() }),
  /** The agent could not take the words just recorded (its turn ended as they arrived): they never reached it. */
  z.strictObject({ type: z.literal('MessageNotTaken'), inst, why: nonEmpty }),
  /** `cause`: what the question is about (its text unless given); the same cause again and again halts. */
  z.strictObject({
    type: z.literal('AskedPerson'),
    item: nonEmpty,
    inst,
    kind: z.enum(['gate', 'question']),
    question: str,
    answers: z.array(nonEmpty),
    commentOn: z.array(nonEmpty),
    show: z.array(nonEmpty),
    cause: str.optional(),
  }),
  z.strictObject({ type: z.literal('Answered'), item: nonEmpty, answer: nonEmpty, comment: str.optional(), by: nonEmpty.optional() }),
  z.strictObject({ type: z.literal('InstanceDone'), inst, branch: nonEmpty.optional() }),
  /** `from`: the step that sent it back. Every loop sent from a step it resets starts its count again. */
  z.strictObject({
    type: z.literal('LoopWentBack'),
    loop: nonEmpty,
    count: z.number().int().positive(),
    max: z.number().int().positive(),
    from: inst,
    to: inst,
    resets: z.array(inst),
    feedback: str.optional(),
  }),
  z.strictObject({ type: z.literal('Jumped'), from: inst, to: inst, skipped: z.array(inst) }),
  z.strictObject({ type: z.literal('Halted'), inst, why: nonEmpty, loop: nonEmpty.optional(), redo: inst.optional() }),
  z.strictObject({ type: z.literal('RetryPressed'), inst, note: str.optional() }),
  z.strictObject({ type: z.literal('ScopeEnded'), scope: nonEmpty, result: nonEmpty }),
  z.strictObject({ type: z.literal('Stopped') }),
  z.strictObject({ type: z.literal('Resumed') }),
  z.strictObject({ type: z.literal('RunEnded'), result: nonEmpty, notice: nonEmpty }),
  /** The engine broke one of its own rules (a bug): the run stops here and says what was found. Nothing moves it on. */
  z.strictObject({ type: z.literal('RunFaulted'), why: nonEmpty }),
]);
export type EngineEventBody = z.infer<typeof EngineEventBody>;
export type EngineEventType = EngineEventBody['type'];

/** One line of a run's log: the body plus its place. */
export type EngineEvent = EngineEventBody & { seq: number; at: string };

const Place = z.strictObject({ seq: z.number().int().positive(), at: z.iso.datetime({ offset: true }) });

/** One line of a log, as read back from storage: proven before it is folded (R4). */
export function checkEvent(line: unknown): Result<EngineEvent> {
  if (typeof line !== 'object' || line === null) return fail('invalid', 'A log line is not an object.');
  const { seq, at, ...body } = line as Record<string, unknown>;
  const place = check(Place, { seq, at });
  if (!place.ok) return place;
  const b = check(EngineEventBody, body);
  if (!b.ok) return b;
  return ok({ ...b.value, ...place.value });
}
