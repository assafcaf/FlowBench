/**
 * The engine service's API, `engine-api/1` (docs/engine-service-spec.md §3): how a client (the
 * Gateway) reaches the engine process over HTTP. The engine core's own contract (`engine/1`,
 * engine.ts) says what a command and an event are; this file says how they travel: a command in
 * an envelope with a required idempotency key, an answer, bounded pages, and stream frames.
 *
 * The command types are the engine's own (`EngineCommands`), never a second list: a command the
 * engine adds joins the API without an edit here.
 */
import { z } from 'zod';
import { Actor, type ErrorCode } from './envelope.js';
import { RepoPath, RepoSnapshot } from './compiler.js';
import { Author, Binding, DRESS_LIMITS, EngineCommands, StartDress, Trial } from './engine.js';
import { RunPlanSchema } from './runplan.js';
import { VERSIONS } from './versions.gen.js';

// The version is worked out from changes/engine-api/ (one file per change, ADR-0055 item 7); that folder is its history.
export const ENGINE_API_CONTRACT = VERSIONS['engine-api'];
export const ENGINE_API_SERVICE = 'engine-api';

/** The header every request names its contract in, and the one that carries the service token. */
export const CONTRACT_HEADER = 'flowbench-contract';

/**
 * Bounds of the API (rule R5). Reaching one is a refusal that names it, never a silent cut. Each
 * is an assumption in docs/assumptions.md (P4, P8, ES9).
 */
export const ENGINE_API_LIMITS = {
  /** P4: a request body, as JSON text in UTF-8. */
  bodyBytes: 1024 * 1024,
  /** P4 (1.7, ADR-0056): a command body, which for a start carries the harness laid down on the run branch, as JSON text in UTF-8. */
  commandBytes: 16 * 1024 * 1024,
  /** P21 (1.7): paths one repository read may name. */
  readPaths: 5000,
  /** ES9: items in one page. */
  page: 1000,
  /** ES9: the page size when a request names none. */
  defaultPage: 100,
  /** An idempotency key, a run id, a request id. */
  idChars: 200,
  /** P8: live streams of one run at once. */
  streamsPerRun: 64,
  /** P8: events a stream may hold unsent before the engine cuts it off (the client resumes). */
  streamBacklog: 1000,
  /** P17: a run file served whole, at most this many bytes. */
  fileBytes: 256 * 1024,
  /** P17: a run file's path, in characters. */
  pathChars: 1024,
} as const;

/** A run's id: letters, digits, `-` and `_`, 1 to 200 long. It is a path segment and a database key, so nothing else. */
export const RunId = z.string().regex(/^[A-Za-z0-9_-]{1,200}$/, 'a run id is 1 to 200 letters, digits, "-" or "_"').meta({ direction: 'command' });

export type EngineCommandType = keyof typeof EngineCommands;
const COMMAND_TYPES = Object.keys(EngineCommands);

export const isEngineCommand = (type: string): type is EngineCommandType => Object.hasOwn(EngineCommands, type);

const key = z.string().min(1).max(ENGINE_API_LIMITS.idChars);

/**
 * A command as it travels. `body` is proven against `EngineCommands[type]` by the engine, after
 * this envelope (an unknown type is refused here, naming the known ones). The key is required:
 * the same key and request answer the same, whatever the link did (ES7).
 */
export const CommandRequest = z.strictObject({
  id: key,
  type: z.string().refine(isEngineCommand, { error: `a command type is one of ${COMMAND_TYPES.join(', ')}` }),
  v: z.literal(1),
  at: z.iso.datetime({ offset: true }),
  by: Actor,
  idempotencyKey: key,
  runId: RunId,
  body: z.unknown(),
}).meta({ direction: 'command' });
export type CommandRequest = z.infer<typeof CommandRequest>;

/** What a command answers when it is done: the run, and the last seq of its log once the command was recorded. */
/**
 * The engine's store (1.17): an id made once, with the time, when its log is made. A store that
 * already held runs when it learned to name itself takes the time of its earliest line it wrote
 * itself, never earlier than it was made. "No such run" from a store is true of that store only:
 * a client's record made before the store existed may belong to another store.
 */
export const EngineStore = z.strictObject({ id: z.string().min(1).max(100), createdAt: z.iso.datetime() });
export type EngineStore = z.infer<typeof EngineStore>;

/** `store` (1.17): the store the run was written to. */
export const CommandAnswer = z.strictObject({ runId: RunId, seq: z.number().int().nonnegative(), store: z.string().min(1).max(100).optional() });
export type CommandAnswer = z.infer<typeof CommandAnswer>;

/** Where a run is, as a list shows it: the fold's own words (engine core), never a second guess. */
/** 1.3: `halted`, a step halted and the run waits on the person (`resumeHalt` or `abandon`; it was `running`). */
/** `halted` also covers the run's own halt (ADR-0051 amendment 2, `RunHalted`): its end could not read its checkout. */
export const RunStatus = z.enum(['running', 'halted', 'stopped', 'ended', 'faulted']);
export type RunStatus = z.infer<typeof RunStatus>;

export const RunSummary = z.strictObject({
  runId: RunId,
  status: RunStatus,
  seq: z.number().int().nonnegative(),
  workflow: z.string().min(1),
  /** Absent only for an imported run whose old files named none (ES27). */
  project: z.string().min(1).optional(),
  startedAt: z.iso.datetime({ offset: true }),
  /** 1.1: an imported run (ES27, `import/0`): a record of an old run, never run here. */
  imported: z.literal(true).optional(),
  /** 1.9: where the run's own folder is on the engine's disk (ADR-0049), so an operator can find it; absent for an imported run. */
  folder: z.string().min(1).optional(),
  /** ADR-0069: one of a set of trials of its version (`RunStarted.trial`). */
  trial: Trial.optional(),
});
export type RunSummary = z.infer<typeof RunSummary>;

const limit = z.coerce.number().int().min(1).max(ENGINE_API_LIMITS.page).default(ENGINE_API_LIMITS.defaultPage);

/** `GET /v1/runs`: runs by id after `after`, at most `limit`. Query values come as text and are proven as numbers. */
export const RunPageQuery = z.strictObject({ after: RunId.optional(), limit }).meta({ direction: 'command' });
export const RunPage = z.strictObject({ runs: z.array(RunSummary).max(ENGINE_API_LIMITS.page), next: RunId.optional() });
export type RunPage = z.infer<typeof RunPage>;

/** `POST /v1/runs/lookup`: the summaries of the runs named (the Gateway's view of a person's own runs). A run with no log is left out. */
export const RunLookup = z.strictObject({ runs: z.array(RunId).min(1).max(ENGINE_API_LIMITS.page) }).meta({ direction: 'command' });
export type RunLookup = z.infer<typeof RunLookup>;
export const RunLookupAnswer = z.strictObject({ runs: z.array(RunSummary).max(ENGINE_API_LIMITS.page) });
export type RunLookupAnswer = z.infer<typeof RunLookupAnswer>;

/**
 * `GET /v1/runs/<id>` (1.17): one run, from the store named. A run the store has no line of, and no
 * import of, is refused with reason `no-such-run` (`REASONS.noRun`) and the store in `details.store`.
 */
export const RunFound = z.strictObject({ run: RunSummary, store: EngineStore });
export type RunFound = z.infer<typeof RunFound>;
/** What a `no-such-run` refusal carries in its details. */
export const NoRunDetails = z.object({ store: EngineStore });

/**
 * `GET /v1/agent` (1.2): what the engine's agents need of a workflow, from the engine's own
 * configuration: `target`, the compile target whose harness files its default agent reads (a plan
 * step that names no harness runs on it), and (1.5, ADR-0043) `harnesses`, every harness it runs
 * an agent for, that one first. The Run dialog checks a version's plan names only those.
 *
 * (1.8, ADR-0046) Whether each agent can work (program, version, transports, sign-in) is the
 * machine's readiness (`POST /v1/readiness`, machine.ts), not part of this answer.
 */
export const SignInState = z.enum(['signed-in', 'signed-out', 'unknown']);
export type SignInState = z.infer<typeof SignInState>;
export const EngineAgent = z.strictObject({
  target: z.string().min(1).max(40),
  harnesses: z.array(z.string().min(1).max(40)).min(1).max(20).optional(),
});
export type EngineAgent = z.infer<typeof EngineAgent>;

/** `GET /v1/runs/<id>/events`: events with seq above `after`, at most `limit`. */
export const EventPageQuery = z.strictObject({ after: z.coerce.number().int().nonnegative().default(0), limit }).meta({ direction: 'command' });
export type EventPageQuery = z.infer<typeof EventPageQuery>;

/**
 * A page of a run's events: each the stored line, whole, proven by the reader with `checkEvent`.
 * `last` is the seq of the log's last event (1.4; before, the page's own last), so a reader reads on
 * while its seq is below it.
 */
export const EventPage = z.strictObject({ runId: RunId, events: z.array(z.unknown()).max(ENGINE_API_LIMITS.page), last: z.number().int().nonnegative() });
export type EventPage = z.infer<typeof EventPage>;

/**
 * A path in a run's own files (engine-api/1.1, ES25): relative to its files folder, `/` between
 * parts, no empty, `.` or `..` part, no `\\`. Empty is the folder itself.
 */
export const RunFilePath = z
  .string()
  .max(ENGINE_API_LIMITS.pathChars)
  .refine((p) => p === '' || (!p.startsWith('/') && !/^[A-Za-z]:/.test(p) && !p.includes('\\') && !p.includes('\0') && p.split('/').every((x) => x !== '' && x !== '.' && x !== '..')), 'a run file path is relative to the run\'s files, with "/" between parts and no empty, "." or ".." part');

/** `GET /v1/runs/<id>/files?path=&after=`: a file of the run's own, or a folder's entries by path after `after`. */
export const RunFilesQuery = z.strictObject({ path: RunFilePath.default(''), after: RunFilePath.optional() }).meta({ direction: 'command' });
export type RunFilesQuery = z.infer<typeof RunFilesQuery>;

export const RunFileEntry = z.strictObject({ path: RunFilePath, kind: z.enum(['file', 'folder']), size: z.number().int().nonnegative(), mtime: z.iso.datetime({ offset: true }) });
export type RunFileEntry = z.infer<typeof RunFileEntry>;

/** A folder's entries in path order, a page at a time (`next` is the `after` of the next page), or a file's text, whole. */
export const RunFilesAnswer = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('folder'), path: RunFilePath, entries: z.array(RunFileEntry).max(ENGINE_API_LIMITS.page), next: RunFilePath.optional() }),
  z.strictObject({ kind: z.literal('file'), path: RunFilePath, size: z.number().int().nonnegative().max(ENGINE_API_LIMITS.fileBytes), mtime: z.iso.datetime({ offset: true }), text: z.string() }),
]);
export type RunFilesAnswer = z.infer<typeof RunFilesAnswer>;

/**
 * Delete an ended run (ES26, 1.1): `branches=true` also deletes its branches in the clone (the run
 * branch and each attempt's), which hold its work; without it they are kept.
 */
export const RunDeleteQuery = z.strictObject({ branches: z.enum(['true', 'false']).default('false').transform((v) => v === 'true') }).meta({ direction: 'command' });
export type RunDeleteQuery = z.infer<typeof RunDeleteQuery>;

/** What a delete removed: the log's lines, whether the run had a folder, and the branches deleted. A run already gone removes nothing. */
export const RunDeleted = z.strictObject({
  runId: RunId,
  removed: z.strictObject({ lines: z.number().int().nonnegative(), files: z.boolean(), branches: z.array(z.string().min(1)) }),
});
export type RunDeleted = z.infer<typeof RunDeleted>;

/** A stream's resume point: `Last-Event-ID` (the last seq the client has) or `?after=`. */
export const StreamFrom = z.coerce.number().int().nonnegative().meta({ direction: 'command' });

/** The HTTP status of each error code (ES6). */
export const HTTP_STATUS = { invalid: 400, incompatible: 400, not_found: 404, conflict: 409, refused: 422, unavailable: 503 } as const satisfies Record<ErrorCode, number>;

/**
 * A branch name or a full commit id, as a read or a start names where it begins (1.7): one line, no
 * space, never an option (a leading "-"), never climbing (".."). git's own rules refuse the rest.
 */
export const RepoAt = z.string().min(1).max(250).regex(/^(?!-)[^\s\0~^:?*[\\]+$/, 'a branch name or a commit id: no spaces and none of ~ ^ : ? * [ \\').refine((s) => !s.includes('..') && !s.endsWith('.lock') && !s.endsWith('/') && !s.startsWith('/'), 'not a branch name git takes');

/**
 * `POST /v1/repos/read` (1.7, ADR-0056): the engine fetches the person's repository into its own
 * clone (ADR-0054 item 2), then answers what `at` holds: the commit it names, every dress state file
 * and every file under a base-copy folder (`DRESS_STATE_PATHS`, `DRESS_BASE_DIRS`), and the files at
 * `paths` that exist there. This is what a dress plan reads (the compiler's `dress.reads`); a
 * commit is never dirty, so `git` says a clean repository.
 */
export const RepoRead = z.strictObject({ repo: z.string().min(1).max(200), at: RepoAt, paths: z.array(RepoPath).max(ENGINE_API_LIMITS.readPaths).default([]) }).meta({ direction: 'command' });
export type RepoRead = z.infer<typeof RepoRead>;
export type RepoReadInput = z.input<typeof RepoRead>;
export const RepoReadAnswer = z.strictObject({
  repo: z.string().min(1),
  /** The full commit id `at` named when the engine read it. */
  commit: z.string().regex(/^([0-9a-f]{40}|[0-9a-f]{64})$/),
  snapshot: RepoSnapshot,
});
export type RepoReadAnswer = z.infer<typeof RepoReadAnswer>;

/** The branch an installed harness is built on (part 2b): `flowbench/install-` and the workflow's ids, one segment each. */
export const INSTALL_BRANCH = /^flowbench\/install-[A-Za-z0-9._-]{1,200}$/;

/**
 * `POST /v1/repos/install` (part 2b, Install harness): the engine makes one commit
 * in its own clone on `branch`, `at` (the commit the plan read) with `dress.effects` applied, and
 * shows the branch in the person's repository through the same mirror as a run's branch. Nothing
 * is written to the person's working tree or to any other branch. A `branch` that exists must be
 * at `at` (else a conflict: plan again). The author is the person (as given, else the repository's
 * own git settings); the committer is FlowBench. `made` is false when the commit would change
 * nothing: the branch is then left at `at`.
 */
export const RepoInstall = z
  .strictObject({
    repo: z.string().min(1).max(200),
    branch: z.string().max(250).regex(INSTALL_BRANCH, 'an install branch is flowbench/install-<workflow>'),
    at: z.string().regex(/^([0-9a-f]{40}|[0-9a-f]{64})$/, 'a full commit id'),
    dress: StartDress,
    message: z.string().min(1).max(DRESS_LIMITS.messageChars),
    author: Author.optional(),
  })
  .meta({ direction: 'command' });
export type RepoInstall = z.infer<typeof RepoInstall>;
export type RepoInstallInput = z.input<typeof RepoInstall>;
export const RepoInstallAnswer = z.strictObject({
  repo: z.string().min(1),
  branch: z.string().min(1),
  /** The branch's head now: the commit made, or `at` when it changed nothing. */
  commit: z.string().regex(/^([0-9a-f]{40}|[0-9a-f]{64})$/),
  made: z.boolean(),
});
export type RepoInstallAnswer = z.infer<typeof RepoInstallAnswer>;

/**
 * `POST /v1/check` (1.7, ADR-0048 item 3): whether this engine can start a run of `plan` on `repo`
 * with `bindings` now: the same function a start's admission runs, so the Run dialog and the start
 * refuse for the same reasons. Each problem says what is wrong and how to fix it.
 */
/**
 * `continues` (ADR-0059 amendment 1): the run a continued start carries from, and what it carries.
 * The engine checks that every run file those steps wrote is still in that run's folder as the run
 * recorded it, and names each one that is not: a start that would carry it is refused here.
 */
export const CheckContinues = z.strictObject({ run: z.string().min(1).max(200), carry: z.array(z.string().min(1).max(500)).min(1).max(5000) });
export type CheckContinues = z.infer<typeof CheckContinues>;
/** (P17-1) A plugin the person picked for a need, kept by the engine for one project and repository. */
export const KeptPick = z.strictObject({ capability: z.string().min(1).max(200), plugin: z.string().min(1).max(200) });
export type KeptPick = z.infer<typeof KeptPick>;
/**
 * (P17-1) A repository setting's value at a project's last start on a repository (`test_command`,
 * say), kept by the engine so the Run dialog offers it again. One line, as the dialog takes it.
 */
export const KeptValue = z.strictObject({ name: z.string().min(1).max(200), value: z.string().min(1).max(1000).regex(/^[^\r\n]*$/) });
export type KeptValue = z.infer<typeof KeptValue>;
/** `project` (P17-1): the answer also gives the picks and setting values kept for this project and repository. */
export const StartCheck = z.strictObject({ repo: z.string().min(1).max(200), project: z.string().min(1).max(200).exactOptional(), plan: RunPlanSchema, bindings: z.array(Binding).default([]), hooked: z.array(z.string().min(1).max(100)).max(500).exactOptional(), continues: CheckContinues.exactOptional() }).meta({ direction: 'command' });
export type StartCheck = z.infer<typeof StartCheck>;
export type StartCheckInput = z.input<typeof StartCheck>;
/**
 * (ADR-0047 amendment 1, QA P15-6) A credential a run's agents will hold, through one tool
 * server: the secrets it reads (`${NAME}`, never a value) with what each one's shape says it
 * reaches, and the run's repository when the server's definition limits itself to it. Starting the
 * run is the person's consent to the list.
 */
export const RunCredential = z.strictObject({
  server: z.string().min(1).max(200),
  /** Who uses it, in people's words: `the run's tracker`, `a plugin of the run's agents`. */
  usedBy: z.string().min(1).max(500),
  secrets: z.array(z.strictObject({ name: z.string().min(1).max(200), reach: z.string().min(1).max(200).optional() })).max(100),
  /** `owner/name`: the server is given the run's repository (`${FLOWBENCH_REPOSITORY}`) and limits itself to it. */
  limitedTo: z.string().min(1).max(300).optional(),
});
export type RunCredential = z.infer<typeof RunCredential>;
/**
 * (ADR-0048 amendment 5) Where a run of this repository can push: the origin of the repository the
 * run's branch is made in, as the engine's clone is given it (without any sign-in its URL carries),
 * and the machine's secrets the person can grant for it in the Run dialog. `host`: the
 * `protocol://host` git asks a credential for; absent where git asks none (a local path, SSH),
 * and then nothing can be granted. The engine is not a sandbox: a granted token reaches what it
 * reaches, which `reach` says where its shape tells.
 */
export const RunPush = z.strictObject({
  origin: z.string().min(1).max(2000),
  host: z.string().min(1).max(300).optional(),
  secrets: z.array(z.strictObject({ name: z.string().min(1).max(200), reach: z.string().min(1).max(200).optional() })).max(500),
});
export type RunPush = z.infer<typeof RunPush>;
export const StartCheckAnswer = z.strictObject({
  problems: z.array(z.string().min(1)).max(100),
  /** Every credential the run's agents will hold, per tool server. */
  credentials: z.array(RunCredential).max(100).optional(),
  /** The run's repository as its host names it (`owner/name`, from the origin of the repository the run's branch is made in), when it has one. */
  repository: z.string().min(1).max(300).optional(),
  /** Where the run can push and what can be granted for it; absent when the repository has no origin (a push then has nowhere to go). */
  push: RunPush.optional(),
  /** (P17-1) The plugin picked for each need at this project's last start on this repository, when a project was named. */
  picks: z.array(KeptPick).max(100).optional(),
  /** (P17-1) Each repository setting's value at this project's last start on this repository, when a project was named. */
  values: z.array(KeptValue).max(500).optional(),
});
export type StartCheckAnswer = z.infer<typeof StartCheckAnswer>;
