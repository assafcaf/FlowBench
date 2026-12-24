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
import { check, fail, ok, sameMajor, type Result } from './envelope.js';
import { Effect } from './compiler.js';
import { mustUnderstand, readAnswer, readEvent, type SkippedEvent } from './readers.js';
import { PLAN_LIMITS, PlanServer, RunPlanSchema } from './runplan.js';
import { MINORS, VERSIONS } from './versions.gen.js';

// The version is worked out from changes/engine/ (one file per change, ADR-0055 item 7); that folder is its history.
export const ENGINE_CONTRACT = VERSIONS.engine;
/** Every event contract a run's log may name in its RunStarted: a minor only adds. */
export const ENGINE_CONTRACTS = MINORS.engine;

export type ScopeId = string;
export type InstanceId = string;

/* ─────────── commands ─────────── */

/** A content hash: `sha256:` and 64 lowercase hex digits. */
const sha256 = z.string().regex(/^sha256:[0-9a-f]{64}$/, 'a hash is "sha256:" and 64 lowercase hex digits');

/**
 * Where a run works, frozen when it starts (finding F3): the repository, the commit its work
 * starts from, and the branch its work goes on. A restarted engine reads it from the log, never
 * from its own configuration.
 */
export const RunPlace = z.strictObject({
  /** The repository as the Repos service names it. */
  repo: z.string().min(1),
  /** The full commit id the run starts from (40 hex digits for SHA-1 repositories, 64 for SHA-256). */
  base: z.string().regex(/^([0-9a-f]{40}|[0-9a-f]{64})$/, 'a base is a full commit id'),
  /** The branch `base` was taken from (its tip when the run started), when the run started on one: run.env's `base`, which scripts compare with a branch name (docs/fb-sh-contract.md); `base` itself is run.env's `base_commit`. */
  baseRef: z.string().min(1).regex(/^[^\r\n]+$/, 'a branch name is one line').optional(),
  branch: z.string().min(1),
});
export type RunPlace = z.infer<typeof RunPlace>;

/** A start's dress (ADR-0048, ADR-0056): bounds, each an assumption in docs/assumptions.md (P21). */
export const DRESS_LIMITS = {
  /** P21: effects one dress may carry. */
  effects: 10_000,
  /** A commit message the person gives (commitWork). */
  messageChars: 500,
  /** Uncommitted files a `work` result names; `dirty` counts them all. */
  workFiles: 200,
} as const;

/**
 * The run's harness (ADR-0048 item 2, as amended): the compiler's dress plan of the run's base, as
 * the changes an applier makes (contracts `Effect`, ADR-0014), in order. The engine lays them over
 * the run's checkout and every worktree made from it, hidden from git: they never enter the run's
 * history. `hash` is the fingerprint of `effects` (SHA-256 over their JSON with keys sorted,
 * `sha256:` + 64 hex): the engine proves it before it applies them, and keeps it in `RunStarted`.
 */
export const StartDress = z.strictObject({
  effects: z.array(Effect).max(DRESS_LIMITS.effects),
  hash: z.string().regex(/^sha256:[0-9a-f]{64}$/, 'a hash is "sha256:" and 64 lowercase hex digits'),
  /** The agents whose hooks the harness declares (ADR-0058): a step of one is admitted only on a harness that runs hooks in an engine run. */
  hooked: z.array(z.string().min(1).max(100)).max(500).exactOptional(),
});
export type StartDress = z.infer<typeof StartDress>;

/**
 * The layout of a run's own folder (ADR-0049): 2 = `<data>/runs/<run>/`, its files a real folder at
 * `<checkout>/.work/runs/<run>/`; 3 = the same inside an opaque folder `<data>/places/<id>/` that
 * names neither `runs/` nor the run, so no absolute path an agent sees shares a segment with a plan
 * path. A run whose RunStarted names none started before both and keeps its files in
 * `<data>/runs/<run>/files/`. A new run always records the current one.
 *
 * Must-understand (ADR-0055 item 1): a reader that meets a layout it does not know refuses the
 * record and says to update, never looks for the run in a folder of a layout it does know.
 */
export const RUN_LAYOUT = 3;
export const RunLayout = mustUnderstand([2, RUN_LAYOUT], (v) => `This run was started by a newer engine (layout ${v}): update FlowBench.`);
export type RunLayout = z.infer<typeof RunLayout>;

/** A capability the plan's steps need, bound to the servers that provide it for this run (resolved before the start, frozen). */
/** The repository setting that holds a need's pick, `use_<capability>` (core needs): `use_tracker`. */
export function needKey(capability: string): string {
  return `use_${capability.replace(/[^A-Za-z0-9_]/g, '_')}`;
}

/**
 * A step need bound for a run: the capability, the servers that serve it, and (P17-1) the Library
 * plugin the person picked for it, which the engine keeps per project and repository so the next
 * start offers it again.
 */
export const Binding = z.strictObject({ capability: z.string().min(1), servers: z.array(z.string().min(1)).min(1), plugin: z.string().min(1).max(200).optional() });
export type Binding = z.infer<typeof Binding>;

/** A machine secret's name (machine `SecretName`): what a push grant names, never a value. */
const PUSH_SECRET = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/, 'a secret name is letters, digits and "_", starting with a letter or "_"');

/**
 * ADR-0069: a run that is one of a set of trials of one version, started by one request: the set's
 * id, which trial this is (1-based) and how many the set holds.
 */
export const TRIALS = { min: 2, max: 10 } as const;
export const Trial = z.strictObject({ set: z.string().regex(/^set-[A-Za-z0-9_-]{1,96}$/), index: z.number().int().min(1).max(TRIALS.max), of: z.number().int().min(TRIALS.min).max(TRIALS.max) }).refine((t) => t.index <= t.of, { error: 'a trial\'s index is at most the size of its set' });
export type Trial = z.infer<typeof Trial>;

/** ADR-0055: every command is read strictly (z.strictObject): a field the engine does not know is refused, never dropped. */
export const StartRun = z.strictObject({
  runId: z.string().min(1),
  /** The compiled run plan the run is pinned to (flowbench.runplan/v1), frozen into the log. Its references are proven by `checkRunPlan`. */
  plan: RunPlanSchema,
  /** The project and the version the plan is, as the Registry names them (registry/1.0 `version.plan`). */
  project: z.string().min(1),
  versionHash: z.string().min(1),
  version: z.number().int().positive().optional(),
  /**
   * The content hash of the compiled harness the plan runs with (agent definitions, skills,
   * scripts, settings). Every worker proves it holds this harness before it acts (finding F3).
   */
  harness: sha256,
  place: RunPlace,
  /** One binding per capability a step needs; a required need with no binding is refused. */
  bindings: z.array(Binding).default([]),
  /** The root workflow it runs. */
  workflow: z.string().min(1),
  inputs: z.record(z.string(), z.string()).default({}),
  /** Plain repository values a brief names (`{param:<name>}`), resolved by Repos before the start. Kept in the log. */
  params: z.record(z.string(), z.string()).default({}),
  /**
   * Secret repository values, by the name of the secret that holds each (finding F22): only the
   * name is kept. The worker resolves it when it uses it, and only for a param the plan declares
   * secret. A name is never also a plain param.
   */
  secrets: z.record(z.string(), z.string().min(1)).default({}),
  /**
   * (ADR-0047 amendment 1) The run's repository as its host names it (`owner/name`): the
   * engine's own reading of the origin of the repository the run's branch is made in (`place.repo`),
   * set by the engine at start; what a client sends here is replaced.
   */
  repository: z.string().regex(/^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)+$/).max(300).optional(),
  /**
   * (ADR-0048 amendment 5) The credential the person granted in the Run dialog for pushes to the
   * run's origin: the name of the machine secret that holds it, never a value. `origin` is the
   * engine's own reading of the origin of the repository the run's branch is made in, set at
   * start; what a client sends there is replaced. Absent: no credential, and a push that needs one
   * fails in git's own words.
   */
  push: z.strictObject({ secret: PUSH_SECRET, origin: z.string().min(1).max(2000).optional() }).optional(),
  /** A run started again from the start: the run it restarts (F6). Nothing of it is carried. */
  restartOf: z.string().min(1).optional(),
  /** A run that goes on from another on a newer version (F6): its steps in `carry` are not run again; each is recorded as carried from `run` at `commit`. */
  continues: z.strictObject({ run: z.string().min(1), commit: z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/), carry: z.array(z.string().min(1)).min(1) }).optional(),
  key: z.string().min(1).max(200).optional(),
  /** ADR-0048: the harness the engine lays down on the run branch before the run starts. Absent: the base holds it already (a run started before ADR-0048). */
  dress: StartDress.optional(),
  /** ADR-0069: one of a set of trials of this version, started together. Kept in the log; it changes nothing the run does. */
  trial: Trial.optional(),
});
export type StartRun = z.infer<typeof StartRun>;
/** A start command as a caller writes it: inputs and params may be left out (they default to none). */
export type StartRunInput = z.input<typeof StartRun>;

/**
 * `key` (every command, optional): the caller's idempotency key. It is recorded on the event the
 * command writes; the same command with a key already in the log is answered ok and writes nothing,
 * and a key already used by another command is refused as a conflict.
 */
const key = z.string().min(1).max(200).optional();

export const Answer = z.strictObject({ item: z.string().min(1), answer: z.string().min(1), comment: z.string().optional(), key });
export type Answer = z.infer<typeof Answer>;

/**
 * Who wrote a person's commit (GitHub's web-commit pattern: the author is the person, the committer
 * is FlowBench): a name and an address as the person gives them or their repository's own git
 * settings hold them. Never made up.
 */
export const Author = z.strictObject({
  name: z.string().min(1).max(200).regex(/^[^\r\n<>]+$/, 'a name is one line without < or >'),
  email: z.string().min(3).max(254).regex(/^[^\s<>@]+@[^\s<>@]+$/, 'an address is name@host'),
});
export type Author = z.infer<typeof Author>;
/** The most run-file paths a halt names; `more` counts the rest. */
export const RUN_FILES_NAMED = 20;
/**
 * ADR-0049 amendment 2: FlowBench's run files (paths under `.work/`) that a branch of the run tracks
 * and the run's base did not. `branch` is the branch that tracks them (the run's, or a worktree's);
 * `commit` the first commit since the base that added one; `paths` the first RUN_FILES_NAMED of
 * them, `more` how many others.
 */
export const RunFilesTracked = z.strictObject({
  branch: z.string().min(1),
  commit: z.string().regex(/^([0-9a-f]{40}|[0-9a-f]{64})$/),
  paths: z.array(z.string().min(1)).min(1).max(RUN_FILES_NAMED),
  more: z.number().int().positive().optional(),
});
export type RunFilesTracked = z.infer<typeof RunFilesTracked>;

/**
 * ADR-0049 amendment 3: a checkout of the run that is not on the branch it must be on (the run
 * checkout on the run branch, a worktree on its own). `expected` is that branch; `on` the branch
 * it is on (absent: on no branch); `commits` how many commits HEAD holds that `expected` does not
 * (absent: not counted). The other branch is never touched.
 */
export const OffBranch = z.strictObject({
  expected: z.string().min(1),
  on: z.string().min(1).optional(),
  commits: z.number().int().nonnegative().optional(),
});
export type OffBranch = z.infer<typeof OffBranch>;

/**
 * What stopped a step (ADR-0051), each with its own id (`halt<seq>`, the seq of its `Halted`):
 * - `step`: the step fell short of what the workflow asks (an output not written, a script that
 *   failed, a check out of tries, a nested workflow that ended unsuccessfully, …);
 * - `conflict`: its work conflicts with work merged since it began;
 * - `loop`: a loop sent the run back as often as it may;
 * - `crash`: it was working when the engine went down, so it may have done part of its work;
 * - `worker`: the platform could not do what the step needed (its worker failed, an agent not signed in,
 *   or, 1.10, FlowBench's run files committed to a branch of the run: `tracked`; or a checkout of
 *   the run left on another branch than its own: `offBranch`).
 */
export const HaltKind = z.enum(['step', 'conflict', 'loop', 'crash', 'worker']);
export type HaltKind = z.infer<typeof HaltKind>;

/**
 * How a halted step goes on (ADR-0051): `retry` does its work again (an agent step from its brief,
 * a conflicting item on the run branch as it is now, a loop one more try); `continue` goes on in
 * the agent's own session, telling it the note; `untrack` (1.10, a halt with `tracked` only) commits
 * the removal of FlowBench's run files from that branch (`git rm --cached`: the files stay on disk;
 * history is never rewritten), its author the person, then goes on where the step stood;
 * `rebranch` (a halt with `offBranch` only, ADR-0049 amendment 3) switches the checkout back to its
 * branch (`git switch`, never forced; a checkout with uncommitted changes is refused, naming them),
 * then does the step's work again as `retry` does;
 * `newWorktree` (a halt with `offBranch` that names the step's own worktree, ADR-0049 amendment 4) leaves that
 * worktree as it is and does the step's work again as `retry` does, in a new worktree of the next attempt from the run branch.
 * Which a halt allows is `haltActions` (@flowbench/engine).
 */
export const HaltAction = mustUnderstand(['retry', 'continue', 'untrack', 'rebranch', 'newWorktree'], (v) => `This run went on from a halt by "${v}", which a newer engine does: update FlowBench.`);
export type HaltAction = z.infer<typeof HaltAction>;

/** The one way on from a halt (ADR-0051): the halt's id, how, and the person's note for the next turn. */
/** `author` (1.10): who `untrack`'s commit is by, unless the repository's own git settings name someone. */
export const ResumeHalt = z.strictObject({ halt: z.string().min(1), action: HaltAction, note: z.string().optional(), author: Author.optional(), key });
export type ResumeHalt = z.infer<typeof ResumeHalt>;
/**
 * Deprecated since engine-api/1.9 (ADR-0051): `resumeHalt` with `action: 'retry'` on the
 * instance's open halt, taken on the same path, so a client that has not updated keeps working
 * through a rollout. It goes in a later major that collects several breaks.
 */
export const Retry = z.strictObject({ inst: z.string().min(1), note: z.string().optional(), key });
export type Retry = z.infer<typeof Retry>;

/** Words for an agent while it works (steering); refused when it is not working. */
export const Message = z.strictObject({ inst: z.string().min(1), text: z.string().min(1), key });
export type Message = z.infer<typeof Message>;

export const Stop = z.strictObject({ key });
export type Stop = z.infer<typeof Stop>;
export const Resume = z.strictObject({ key });
export type Resume = z.infer<typeof Resume>;
/** The person gives the run up (F6): it ends `abandoned`, saying why; what is in flight is told to stop. */
export const Abandon = z.strictObject({ why: z.string().min(1), key });
export type Abandon = z.infer<typeof Abandon>;
/**
 * The person commits what the workflow left uncommitted in the run's checkout when the run ended
 * (ADR-0048 item 6): onto the run's branch, with their message. The engine never does it on the
 * workflow's behalf; this is the person's own act.
 */
export const CommitWork = z.object({ message: z.string().min(1).max(DRESS_LIMITS.messageChars).regex(/^[^\r\n]+$/, 'a commit message here is one line'), author: Author.optional(), key });
export type CommitWork = z.infer<typeof CommitWork>;

/**
 * ADR-0060: who gets the next free slot of a machine among its runs. Must-understand: a reader that
 * does not know a priority cannot schedule by it.
 */
export const RunPriority = mustUnderstand(['high', 'normal', 'low'], (v) => `This run has the priority "${v}", which a newer engine sets: update FlowBench.`);
export type RunPriority = z.infer<typeof RunPriority>;

/** ADR-0060's step key: `<workflow>.<step id>`, the step as its workflow names it. */
export const StepKey = z.string().max(201).regex(/^[A-Za-z0-9_-]{1,100}\.[A-Za-z0-9_-]{1,100}$/, 'a step is named <workflow id>.<step id>');

/**
 * One run control (ADR-0060): it changes when the run's steps start, never what runs. `cap`: at
 * most `at` at once, for the whole run or for one fan-out step (`null`: no cap beyond the
 * workflow's). `pause`: no new start while paused. `hold`: one copy of a fan-out (an instance or a
 * scope of the run) waits until released. `priority`: who gets a machine's next free slot.
 */
export const ControlChange = z.discriminatedUnion('what', [
  z.strictObject({ what: z.literal('cap'), step: StepKey.optional(), at: z.number().int().min(1).nullable() }),
  z.strictObject({ what: z.literal('pause'), paused: z.boolean() }),
  z.strictObject({ what: z.literal('hold'), copy: z.string().min(1).max(500), held: z.boolean() }),
  z.strictObject({ what: z.literal('priority'), priority: RunPriority }),
]);
export type ControlChange = z.infer<typeof ControlChange>;

/**
 * engine-api 1.x (ADR-0060): set one run control (`change`), or undo one set before (`undo`: the
 * seq of its `RunControlled`, which puts back what it replaced). A value the run cannot take is
 * refused with its reason.
 */
/**
 * Through whom a control came (ADR-0060 condition 2): `orchestrator` when the person said it in
 * words to the run's orchestrator, whose tools sent it with a grant for that one run. Only the
 * Gateway sets it, from the grant; the actor is still the person who wrote the words.
 */
export const ControlVia = z.literal('orchestrator');
export type ControlVia = z.infer<typeof ControlVia>;

export const Control = z
  .strictObject({ change: ControlChange.optional(), undo: z.number().int().positive().optional(), via: ControlVia.optional(), key })
  .refine((c) => (c.change === undefined) !== (c.undo === undefined), 'a control command sets one change or undoes one, never both or neither');
export type Control = z.infer<typeof Control>;

export const EngineCommands = { start: StartRun, answer: Answer, resumeHalt: ResumeHalt, retry: Retry, message: Message, stop: Stop, resume: Resume, abandon: Abandon, commitWork: CommitWork, control: Control } as const;

/* ─────────── effects: what the engine asks a worker to do ─────────── */

const str = z.string();
const nonEmpty = z.string().min(1);
const inst = nonEmpty;
const hashes = z.record(z.string(), z.string().nullable());
const tokenCount = z.number().int().nonnegative();
/**
 * Tokens as the harness counts them (finding F7). Cache reads and writes are priced apart, so
 * they are counted apart; each is absent when the harness does not report it (never a guessed 0).
 */
const tokens = z.strictObject({ input: tokenCount, output: tokenCount, cacheRead: tokenCount.optional(), cacheWrite: tokenCount.optional() });

/** A capability a step needs (a tracker, …): the engine gives the agent the servers its repository picked. */
export const Need = z.strictObject({ capability: nonEmpty, optional: z.boolean() });
export type Need = z.infer<typeof Need>;

export const EffectInput = z.discriminatedUnion('kind', [
  /** Commit the run checkout (before a step that works in its own worktree). */
  z.strictObject({ kind: z.literal('commit'), message: nonEmpty }),
  /** A git worktree for one attempt of an instance; answers its folder and branch. Asked again for the same attempt, it answers the same worktree. */
  z.strictObject({ kind: z.literal('worktree'), inst, attempt: z.number().int().nonnegative() }),
  /** The outputs as they are now (content hashes, null = missing), where the instance works. */
  z.strictObject({ kind: z.literal('snapshot'), inst, paths: z.array(nonEmpty), cwd: nonEmpty.optional() }),
  /** One agent turn: a new session from `prompt`, or the session `session` told `say`. */
  z.strictObject({
    kind: z.literal('turn'),
    inst,
    agent: nonEmpty,
    /** The coding-agent CLI to start (the plan step's `harness`, ADR-0043); absent: the engine's default agent. */
    harness: nonEmpty.optional(),
    /** The model and effort the session is set to (the plan step's), where its CLI's files cannot say them. */
    model: nonEmpty.optional(),
    effort: nonEmpty.optional(),
    step: nonEmpty,
    fresh: z.boolean(),
    prompt: str,
    say: str.optional(),
    session: nonEmpty.optional(),
    /**
     * ADR-0063: the step keeps its session between a loop's tries, so `session` must be continued:
     * a worker that cannot fails the turn, never starts a new session in its place.
     */
    keep: z.literal(true).optional(),
    item: str.optional(),
    needs: z.array(Need).optional(),
    /** The servers bound to the needs, from RunStarted: the worker gives the agent exactly these. */
    bindings: z.array(Binding).optional(),
    /**
     * Every tool server the turn is given (ADR-0047): the needs' bound servers (`as` = the need's
     * session name) and its agent's own plugins' (`as` = the server's name), each with the plan's
     * pinned definition when the plan has one. The worker gives the agent exactly these.
     */
    servers: z.array(z.strictObject({ as: nonEmpty, server: nonEmpty, def: PlanServer.optional() })).optional(),
    /** The run's repository (RunStarted): what a server's `${FLOWBENCH_REPOSITORY}` is filled with. */
    repository: nonEmpty.optional(),
    /** Secret params the prompt names as `{param:<name>}`, left for the worker to fill from the secret store. */
    secrets: z.array(z.strictObject({ param: nonEmpty, secret: nonEmpty })).optional(),
    /** Harness files that name repository settings as `{param:<name>}`, and the plain values to put there, where the agent works, before the turn (ADR-0041). */
    fill: z.strictObject({ files: z.array(nonEmpty), params: z.record(nonEmpty, str) }).optional(),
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
  /** What the repository holds as the run ends; with `commit`, the person's commit of what was left uncommitted first (`commitWork`: an effect in logs before 1.9; from 1.9 the engine asks a worker for it outside the run's effects and records `WorkCommitted`). */
  /**
   * `untrack` (1.10, ADR-0049 amendment 2): first commit the removal of FlowBench's run files from
   * `branch` (the run's, or a worktree's), as `resumeHalt {action: 'untrack'}` asks; the reading
   * names that commit. Never an effect in the log: the engine asks a worker for it directly and
   * records `HaltResumed` with the commit made.
   */
  z.strictObject({
    kind: z.literal('work'),
    commit: z.strictObject({ message: nonEmpty, by: nonEmpty.optional(), author: Author.optional() }).optional(),
    untrack: z.strictObject({ branch: nonEmpty, author: Author.optional() }).optional(),
    /**
     * `rebranch` (ADR-0049 amendment 3): first switch the checkout of the run that should be on
     * `branch` back to it, as `resumeHalt {action: 'rebranch'}` asks (never forced, stashed or reset;
     * refused while that checkout has uncommitted changes; nothing when it is on `branch` already).
     * Never an effect in the log: the engine asks a worker for it directly.
     */
    rebranch: z.strictObject({ branch: nonEmpty }).optional(),
  }),
  /**
   * A message connection (ADR-0019): the note at `file`, written by `inst`, into the live session of
   * `to`'s turn now in flight. The worker delivers it as written, or says it could not.
   */
  z.strictObject({ kind: z.literal('deliver'), inst, to: inst, file: nonEmpty, cwd: nonEmpty.optional() }),
]);
export type EffectInput = z.infer<typeof EffectInput>;
export type EffectKind = EffectInput['kind'];

/**
 * The most of an agent process's stderr a turn's result keeps (ADR-0051): its last characters, with
 * secret values redacted as everything a worker reports is. The engine adds nothing of its own to it.
 */
export const STDERR_MAX = 8_192;

/**
 * The end of an agent's stderr within `STDERR_MAX` (ADR-0051). Text that fits and was not cut stays
 * as written. Otherwise the start goes, up to and with the first whole line break, so no part of
 * a line is kept without its start (a secret's end could not be matched by redaction, and a
 * redaction mark would be broken), and "…" on a line of its own says words came before.
 * `cut` says the caller already lost the start (a runner keeps only a tail as the process writes).
 */
export function stderrEnd(text: string, cut: boolean): string {
  if (!cut && text.length <= STDERR_MAX) return text;
  const room = text.slice(-(STDERR_MAX - ELLIPSIS_LINE.length));
  const nl = room.indexOf('\n');
  return nl === -1 ? '…' : `${ELLIPSIS_LINE}${room.slice(nl + 1)}`;
}
const ELLIPSIS_LINE = '…\n';

/**
 * What the run's checkout holds (the `work` effect's result, W8): its branch, the commits since the
 * run's base and the uncommitted files (`dirty` counts them; `files`, 1.7, names the first
 * DRESS_LIMITS.workFiles, `git status` paths from the checkout's root). 1.9: `commit`, the commit a
 * person's commit made; `author`, the author the repository's own git settings give (a name and an
 * address both set), which a person's commit takes unless they give their own.
 */
/**
 * ADR-0059 amendment 1: where the run's checkout stood after an effect that runs the
 * workflow's code or moves its git (a turn, a script, a check, a commit, an integration, the end's
 * reading): the commit HEAD names and the branch it is on (absent: detached). A fact read from the
 * checkout, never a reading of what the workflow meant by its branches.
 */
export const Head = z.strictObject({ commit: z.string().regex(/^([0-9a-f]{40}|[0-9a-f]{64})$/), branch: z.string().min(1).optional() });
export type Head = z.infer<typeof Head>;

/**
 * ADR-0049 amendment 3 (FLOW-133): where a step's own worktree stood after its turn or check, read
 * from that worktree as `Head` is from the run checkout; `offBranch` when it is not on its own branch
 * (`flowbench/<run>-<slug>`). Present only when the effect ran in a worktree of the run; `head` and
 * `offBranch` beside it still say where the run checkout stood. A log without it halts on nothing.
 */
export const WorktreeStand = z.strictObject({ head: Head, offBranch: OffBranch.optional() });
export type WorktreeStand = z.infer<typeof WorktreeStand>;

export const WorkReading = z.strictObject({
  kind: z.literal('work'),
  branch: z.string().min(1).optional(),
  commits: z.number().int().nonnegative().optional(),
  dirty: z.number().int().nonnegative(),
  files: z.array(z.string().min(1)).max(DRESS_LIMITS.workFiles).optional(),
  commit: z.string().regex(/^([0-9a-f]{40}|[0-9a-f]{64})$/).optional(),
  author: Author.optional(),
  head: Head.optional(),
});
export type WorkReading = z.infer<typeof WorkReading>;

/**
 * ADR-0059 amendment 1: `hashes` on a script's, a run-files copy's and a gather's result: the content hash of
 * each run file it wrote (null: not there), as a turn's result has them, so a run that continues it
 * can lay that work down and prove it is the same (ADR-0059 amendment 1).
 */
export const EffectResult = z.union([
  z.strictObject({ kind: z.literal('commit'), head: Head.optional() }),
  z.strictObject({ kind: z.literal('worktree'), dir: nonEmpty, branch: nonEmpty }),
  z.strictObject({ kind: z.literal('snapshot'), hashes }),
  /**
   * `model`: the model the turn ran on, as the harness reports it after the step's model was applied
   * (absent when it says none: the run page then shows the model the step asked for, marked so).
   * `stderr` (1.5): the last of what the agent process wrote to stderr during the turn, as it wrote it.
   * `offBranch` on a turn's, a check's and a script's result (ADR-0049 amendment 3): the run checkout
   * was not on the run branch when it ended, as the worker read it. `worktree` on a turn's and a
   * check's result: where the step's own worktree stood (`WorktreeStand`).
   */
  z.strictObject({ kind: z.literal('turn'), stopReason: nonEmpty, last: str, session: nonEmpty.optional(), error: nonEmpty.optional(), hashes, tokens: tokens.optional(), model: nonEmpty.optional(), stderr: z.string().min(1).max(STDERR_MAX).optional(), tracked: RunFilesTracked.optional(), head: Head.optional(), offBranch: OffBranch.optional(), worktree: WorktreeStand.optional() }),
  z.strictObject({ kind: z.literal('check'), passed: z.boolean(), output: str, head: Head.optional(), offBranch: OffBranch.optional(), worktree: WorktreeStand.optional() }),
  z.strictObject({ kind: z.literal('script'), passed: z.boolean(), output: str, report: str.optional(), hashes: hashes.optional(), head: Head.optional(), offBranch: OffBranch.optional() }),
  z.strictObject({ kind: z.literal('list'), lines: z.array(str).max(PLAN_LIMITS.items + 1).nullable() }),
  z.strictObject({ kind: z.literal('files'), hashes: hashes.optional() }),
  z.strictObject({ kind: z.literal('save'), branch: nonEmpty.nullable() }),
  z.strictObject({ kind: z.literal('integrate'), ok: z.literal(true), head: Head.optional() }),
  z.strictObject({ kind: z.literal('integrate'), ok: z.literal(false), branch: nonEmpty, files: z.array(nonEmpty), head: Head.optional() }),
  z.strictObject({ kind: z.literal('gather'), ok: z.boolean(), error: nonEmpty.optional(), hashes: hashes.optional() }),
  WorkReading,
  z.strictObject({ kind: z.literal('deliver'), delivered: z.literal(true) }),
  z.strictObject({ kind: z.literal('deliver'), delivered: z.literal(false), why: nonEmpty }),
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
  /**
   * A tool call, reported when it starts and on every update that changes what it shows (ADR-0051).
   * `call` (1.1): the call's own id, the same on each report; `status` (1.1): `pending` or
   * `running` while it works, `completed` or `failed` once. A report with no `call` (1.0) is one
   * finished call; `ok` says how it ended.
   */
  z.strictObject({
    kind: z.literal('tool'),
    name: nonEmpty,
    call: nonEmpty.optional(),
    status: z.enum(['pending', 'running', 'completed', 'failed']).optional(),
    ok: z.boolean().optional(),
    tool: str.optional(),
    act: str.optional(),
    paths: z.array(str).optional(),
    error: str.optional(),
  }),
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
  /** Everything the run is pinned to (finding F3), and the contract that wrote the log (F17). */
  z.strictObject({
    type: z.literal('RunStarted'),
    // any engine/1.x wrote a log every engine/1 reads (ADR-0055); the writer names its own
    contract: sameMajor(ENGINE_CONTRACT),
    runId: nonEmpty,
    plan: RunPlanSchema,
    project: nonEmpty,
    versionHash: nonEmpty,
    version: z.number().int().positive().optional(),
    harness: sha256,
    place: RunPlace,
    layout: RunLayout.optional(),
    bindings: z.array(Binding),
    workflow: nonEmpty,
    inputs: params,
    params,
    secrets: params,
    restartOf: nonEmpty.optional(),
    /** The run's repository (`StartRun.repository`): what `${FLOWBENCH_REPOSITORY}` is filled with. */
    repository: nonEmpty.optional(),
    /** ADR-0048 amendment 5: where the run's pushes go and the machine secret granted for them, by name (`StartRun.push`). */
    push: z.strictObject({ secret: nonEmpty, origin: nonEmpty }).optional(),
    continues: z.strictObject({ run: nonEmpty, commit: z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/), carry: z.array(inst).min(1) }).optional(),
    key: nonEmpty.optional(),
    /** ADR-0048: the harness laid down on the run branch, by its hash and size; the effects themselves the engine keeps beside its log, proven against the hash (an overlay, never in the branch's history). */
    dress: z.strictObject({ hash: StartDress.shape.hash, effects: z.number().int().nonnegative() }).optional(),
    /** ADR-0069: one of a set of trials (`StartRun.trial`). */
    trial: Trial.optional(),
  }),
  z.strictObject({ type: z.literal('ScopeOpened'), scope: nonEmpty, workflow: nonEmpty, parent: inst.optional(), copy: Copy.optional() }),
  z.strictObject({ type: z.literal('StepSkipped'), inst }),
  /** A step of the run this one continues (`RunStarted.continues`): done there, so not run again here; its work is in `commit`. */
  z.strictObject({ type: z.literal('InstanceCarried'), inst, run: nonEmpty, commit: nonEmpty }),
  /**
   * `join: first` was met by another item or copy: this one, already begun, is stopped at once, with
   * everything inside it. What it wrote stays on its branch. An outcome of its own: not skipped (it
   * ran), not failed (nothing went wrong).
   */
  z.strictObject({ type: z.literal('Cancelled'), inst, why: nonEmpty }),
  z.strictObject({ type: z.literal('InstanceReady'), inst, attempt: z.number().int().positive(), line: str.optional() }),
  z.strictObject({ type: z.literal('WaitingForSlot'), inst, group: nonEmpty, max: z.number().int().positive() }),
  z.strictObject({ type: z.literal('SlotTaken'), inst, group: nonEmpty }),
  z.strictObject({ type: z.literal('SlotGiven'), inst, group: nonEmpty }),
  /** `key`: only on the effect a person's command asks for (`commitWork`), its idempotency key. */
  z.strictObject({ type: z.literal('EffectRequested'), id: nonEmpty, inst: inst.optional(), input: EffectInput, key: nonEmpty.optional() }),
  /**
   * ADR-0061 (engine/1.x): a turn or a script waits for room on this machine before it starts (all
   * its slots busy, or its memory under the floor); `why` says which, in the person's words. Written
   * when the wait begins or its reason changes; the effect's `EffectStarted` ends it.
   */
  z.strictObject({ type: z.literal('EffectWaiting'), id: nonEmpty, why: nonEmpty }),
  z.strictObject({ type: z.literal('EffectDone'), id: nonEmpty, result: EffectResult }),
  /** The worker could not do it (not the step's failure: the platform's). */
  /** `tracked` (1.10): the effect stopped because a branch of the run tracks FlowBench's run files (ADR-0049 amendment 2). */
  /** `offBranch` (ADR-0049 amendment 3): the effect stopped because a checkout of the run is not on its branch. */
  z.strictObject({ type: z.literal('EffectFailed'), id: nonEmpty, error: nonEmpty, tracked: RunFilesTracked.optional(), offBranch: OffBranch.optional() }),
  /**
   * A turn or a script was handed to its worker (decision D6): from here on it may have done part of
   * its work. One that was started when the engine went down is never redone on its own: its step
   * halts and the person decides. An effect asked for and never started is redone.
   */
  z.strictObject({ type: z.literal('EffectStarted'), id: nonEmpty }),
  z.strictObject({ type: z.literal('EffectProgress'), id: nonEmpty, progress: Progress }),
  /** The person's words for a working agent, recorded before they are handed to it. */
  z.strictObject({ type: z.literal('Messaged'), inst, text: nonEmpty, by: nonEmpty.optional(), key: nonEmpty.optional() }),
  /** The agent could not take the words just recorded (its turn ended as they arrived): they never reached it. */
  z.strictObject({ type: z.literal('MessageNotTaken'), inst, why: nonEmpty }),
  /** A message connection's note (`hash`: what the file held) reached `to`'s live session (ADR-0019). */
  z.strictObject({ type: z.literal('MessageDelivered'), inst, to: inst, file: nonEmpty, hash: nonEmpty }),
  /** It did not: `to` was not working then, or its session could not take it. A message never starts a step. */
  z.strictObject({ type: z.literal('MessageDropped'), inst, to: inst, file: nonEmpty, hash: nonEmpty, why: nonEmpty }),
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
  z.strictObject({ type: z.literal('Answered'), item: nonEmpty, answer: nonEmpty, comment: str.optional(), by: nonEmpty.optional(), key: nonEmpty.optional() }),
  /** `head` (ADR-0059 amendment 1): where the run's checkout stood when the step ended, as its own last effect read it. */
  z.strictObject({ type: z.literal('InstanceDone'), inst, branch: nonEmpty.optional(), head: Head.optional() }),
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
  /** A step stops and the person decides (ADR-0051). Its id is `halt<seq>`; `kind` (1.1; a 1.0 log's is read from `redo` and `loop`). */
  z.strictObject({ type: z.literal('Halted'), inst, why: nonEmpty, kind: HaltKind.optional(), budget: z.strictObject({ spent: z.number().int().nonnegative(), limit: z.number().int().positive() }).optional(), loop: nonEmpty.optional(), redo: inst.optional(), tracked: RunFilesTracked.optional(), offBranch: OffBranch.optional() }),
  /** 1.0 only: the Retry a 1.0 log holds. It is read as `HaltResumed`; the engine no longer writes it. */
  z.strictObject({ type: z.literal('RetryPressed'), inst, note: str.optional(), key: nonEmpty.optional() }),
  /** 1.1: the person's way on from halt `halt` of `inst` (the `resumeHalt` command); the note goes to the next turn of the step that works next. */
  z.strictObject({ type: z.literal('HaltResumed'), halt: nonEmpty, inst, action: HaltAction, note: str.optional(), by: nonEmpty.optional(), commit: z.string().regex(/^([0-9a-f]{40}|[0-9a-f]{64})$/).optional(), author: Author.optional(), key: nonEmpty.optional() }),
  /**
   * ADR-0051 amendment 2: the run itself halts, at no step: the end's reading of the run's checkout
   * (`effect`, a run-level `work` effect) failed. Its id is `halt<seq>`, as every halt's; `resumeHalt`
   * names it. `offBranch`: the failure found the run checkout on another branch. An older reader
   * skips it (ADR-0055).
   */
  z.strictObject({ type: z.literal('RunHalted'), effect: nonEmpty, why: nonEmpty, kind: HaltKind, offBranch: OffBranch.optional() }),
  /** ADR-0051 amendment 2: the person's way on from the run's own halt `halt` (`resumeHalt`): its reading is asked again. Abandon is the run's `abandon`. */
  z.strictObject({ type: z.literal('RunHaltResumed'), halt: nonEmpty, action: HaltAction, by: nonEmpty.optional(), key: nonEmpty.optional() }),
  z.strictObject({ type: z.literal('ScopeEnded'), scope: nonEmpty, result: nonEmpty }),
  z.strictObject({ type: z.literal('Stopped'), key: nonEmpty.optional() }),
  /** `crash`: the engine opened a run that was working when it went down (not a person's Resume after Stop). */
  z.strictObject({ type: z.literal('Resumed'), crash: z.literal(true).optional(), key: nonEmpty.optional() }),
  /** `abandoned`: the person gave the run up (`by`, `why`, F6); any other result is the workflow's end. */
  /** `head` (ADR-0059 amendment 1): where the run's checkout stood when it ended, as the end's reading found it. */
  z.strictObject({ type: z.literal('RunEnded'), result: nonEmpty, notice: nonEmpty, by: nonEmpty.optional(), why: nonEmpty.optional(), key: nonEmpty.optional(), head: Head.optional() }),
  /** The engine broke one of its own rules (a bug): the run stops here and says what was found. Nothing moves it on. */
  z.strictObject({ type: z.literal('RunFaulted'), why: nonEmpty }),
  /**
   * 1.9: a person committed what an ended run left (`commitWork`, ADR-0048 item 6): a fact about the
   * run's branch, never an effect of the run, so the run stays as it ended. `work` is the checkout
   * read again after the commit (`commit` names the commit made); `by` the person, the actor.
   */
  z.strictObject({ type: z.literal('WorkCommitted'), message: nonEmpty, by: nonEmpty.optional(), author: Author.optional(), work: WorkReading, key: nonEmpty.optional() }),
  /**
   * 1.x (ADR-0060): a person set a run control. `prior` is what it replaced (the same control, as it
   * stood), so an undo puts it back; `undoes` names the seq of the `RunControlled` an undo reverts.
   */
  z.strictObject({ type: z.literal('RunControlled'), change: ControlChange, prior: ControlChange, by: nonEmpty.optional(), via: ControlVia.optional(), undoes: z.number().int().positive().optional(), key: nonEmpty.optional() }),
])
  // ADR-0055: a minor version may add an event type; a reader skips one it does not know (readEngineEvent)
  .meta({ open: true });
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

/** A line of a run's log of a type this reader does not know: it keeps its place in the stream, and nothing else. */
export type SkippedLine = SkippedEvent & { seq: number; at: string };

/** A line of a run's log as another service reads it: an event it knows, or one it skips. */
export type RunLine = EngineEvent | SkippedLine;

/**
 * One line of a run's log as **another service** reads it (ADR-0055): fields this reader does not
 * know are dropped, and an event type a newer engine/1 minor added is skipped (`{ unknownType, seq, at }`,
 * so a reader still follows the stream's order). The engine reads its own log with `checkEvent`.
 */
export function readEngineEvent(line: unknown): Result<RunLine> {
  if (typeof line !== 'object' || line === null) return fail('invalid', 'A log line is not an object.');
  const { seq, at, ...body } = line as Record<string, unknown>;
  const place = readAnswer(Place, { seq, at });
  if (!place.ok) return place;
  const b = readEvent(EngineEventBody, body);
  if (!b.ok) return b;
  return ok({ ...b.value, ...place.value });
}
