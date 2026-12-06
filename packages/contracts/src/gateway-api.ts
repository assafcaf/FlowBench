/**
 * The Gateway's API, `gateway/1.8` (docs/engine-service-spec.md §6, ADR-0024): how a person's
 * client (the web app, the CLI, MCP) reaches FlowBench. A person signs in with an access token
 * issued to them and gets a session; every request after that carries the session. The Gateway
 * fills who acts, keeps each person to their own runs, starts a run from a published version,
 * and passes the engine's answers and events through.
 *
 * The engine's own commands (`EngineCommands`) are the commands a person may send, but `start`,
 * which is a request of its own: the person names a version, never a plan.
 *
 * gateway/1.6 (ADR-0046, GW18): the machine's readiness and setup (`/v1/engine/readiness`,
 * `/v1/engine/setup…`), as the engine answers them.
 */
import { z } from 'zod';
import { Binding, EngineCommands, RunPlace, StartRun } from './engine.js';
import { RepoAt, RunId, RunSummary, type EngineCommandType } from './engine-api.js';
import { DressOptions } from './compiler.js';

// 1.7: the run command `resumeHalt` (ADR-0051); `retry` stays as its deprecated alias.
// 1.8: `POST /v1/runs/preflight` and a start's `dress` (ADR-0048, ADR-0056, GW19).
// 1.9: a run's engine summary names its folder on the engine's disk (ADR-0049 amendment 1).
// 1.10: a run kept in another engine store says so (`MyRun.elsewhere`), and `GET /v1/runs?only=elsewhere`
// lists them all with their count (QA P6-4, GW5, Settings › Runs).
export const GATEWAY_CONTRACT = 'gateway/1.10';
export const GATEWAY_SERVICE = 'gateway';

/** The header a request names its idempotency key in (every POST but sign-in, GW6). */
export const IDEMPOTENCY_HEADER = 'idempotency-key';
/** The header a client names itself in (`web`, `cli`, `mcp`…); it is recorded as the actor's client. */
export const CLIENT_HEADER = 'flowbench-client';

/**
 * The Run dialog's repository work (gateway/1.2, ADR-0033, GW14): a signed-in person's
 * `<LAUNCH_PREFIX><route>` is passed to the launcher (the server that lists, dresses and preflights
 * repositories) as `/runs<route>`, with a launch grant for that one request in `LAUNCH_GRANT_HEADER`.
 * Only these routes pass; adding a folder from elsewhere on a machine stays with that machine's own
 * page. gateway/1.4 (ADR-0044, GW16): a new repository, or a clone of an https address, made in the
 * launcher's repositories folder. gateway/1.5 (ADR-0050): the launch progress is no longer a route
 * of its own; it is the `launch` topic of the live stream (`LIVE_PATH`).
 */
export const LAUNCH_PREFIX = '/v1/launch';
export const LAUNCH_GRANT_HEADER = 'flowbench-launch-grant';
export const LAUNCH_ROUTES: Readonly<Record<'GET' | 'POST', readonly string[]>> = {
  GET: ['/folders'],
  POST: ['/folders/fix', '/folders/remove', '/folders/create', '/folders/clone', '/folders/clone/dismiss', '/launch/plan', '/launch'],
};

/** Bounds of the API (rule R5). Each is an assumption in docs/assumptions.md (GA rows). */
export const GATEWAY_LIMITS = {
  /** GA4: a request body. */
  bodyBytes: 1024 * 1024,
  /** GA5: runs in one page. */
  page: 100,
  defaultPage: 50,
  /** GA6: a client's idempotency key. With the person's name in front it fits the engine's 200. */
  keyChars: 128,
} as const;

/** A person's name: lower-case letters, digits, `.`, `_`, `-`, 1 to 64 long (it prefixes their idempotency keys). */
export const Person = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/, 'a person is 1 to 64 lower-case letters, digits, ".", "_" or "-", starting with a letter or digit').meta({ direction: 'command' });
export type Person = z.infer<typeof Person>;

/** A client's idempotency key: printable, no spaces, at most `keyChars`. */
export const ClientKey = z.string().regex(/^[\x21-\x7e]+$/, 'an idempotency key is printable characters with no spaces').max(GATEWAY_LIMITS.keyChars).meta({ direction: 'command' });
/** A client's name, as `CLIENT_HEADER` gives it. */
export const ClientName = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/, 'a client name is 1 to 40 lower-case letters, digits or "-", starting with a letter').meta({ direction: 'command' });

/** `POST /v1/sign-in`: the access token issued to the person. */
export const SignIn = z.strictObject({ token: z.string().min(1).max(512) }).meta({ direction: 'command' });
export type SignIn = z.infer<typeof SignIn>;
/** A session: what every request after sign-in carries as `Authorization: Bearer <session>`. */
export const SessionAnswer = z.strictObject({ session: z.string().min(1), person: Person, expiresAt: z.iso.datetime() });
export type SessionAnswer = z.infer<typeof SessionAnswer>;
/** `GET /v1/me`: who the session is. */
export const Me = z.strictObject({ person: Person, expiresAt: z.iso.datetime() });
export type Me = z.infer<typeof Me>;

/**
 * `POST /v1/runs`: start a run of a published version (GW5). The plan, its hash and its harness
 * come from the Registry, never from the client. A run it restarts or continues must be the
 * person's own.
 */
export const StartRequest = z.strictObject({
  project: z.string().min(1).max(64),
  version: z.number().int().positive(),
  /** The workflow to start: one the plan can start on its own (a root workflow). The version's root when it names none. */
  workflow: z.string().min(1).max(200).optional(),
  place: RunPlace,
  bindings: z.array(Binding).default([]),
  inputs: StartRun.shape.inputs,
  params: StartRun.shape.params,
  secrets: StartRun.shape.secrets,
  restartOf: RunId.optional(),
  continues: StartRun.shape.continues,
  /**
   * gateway/1.8 (ADR-0048, ADR-0056): how the harness is laid down on the run's branch. `set`: the
   * repository settings written when the dress makes `.flowbench/config.env`; `replace`: run on the
   * harness's version of the person's files that conflict with it (theirs stay on their branch).
   */
  dress: z.strictObject({ set: DressOptions.shape.set, replace: z.boolean().optional() }).optional(),
}).meta({ direction: 'command' });
export type StartRequest = z.infer<typeof StartRequest>;

/**
 * `POST /v1/runs/preflight` (gateway/1.8, ADR-0048 item 3): everything a start checks, with nothing
 * written anywhere: the version's plan, whether the engine can run it on the repository with these
 * bindings (the start's own admission), and the dress of the base (`at`: a branch of the person's
 * repository, or a commit) planned by the Compiler. The start runs the same checks again.
 */
export const PreflightRequest = z.strictObject({
  project: StartRequest.shape.project,
  version: StartRequest.shape.version,
  workflow: StartRequest.shape.workflow,
  repo: z.string().min(1).max(200),
  at: RepoAt,
  bindings: StartRequest.shape.bindings,
  dress: StartRequest.shape.dress,
}).meta({ direction: 'command' });
export type PreflightRequest = z.infer<typeof PreflightRequest>;
export type PreflightRequestInput = z.input<typeof PreflightRequest>;

const DressFile = z.strictObject({ path: z.string().min(1), action: z.enum(['create', 'update', 'merge', 'delete']) });
export const PreflightAnswer = z.strictObject({
  /** Nothing stops a start. */
  ok: z.boolean(),
  /** The commit `at` named: the run's base. */
  commit: z.string().regex(/^([0-9a-f]{40}|[0-9a-f]{64})$/).optional(),
  /** Why the engine could not start it now (admission's own words). */
  problems: z.array(z.string().min(1)),
  /** The harness laid down on the run branch, and what it changes there. */
  dress: z
    .strictObject({
      harness: z.strictObject({ name: z.string(), version: z.string(), hash: z.string() }),
      replaced: z.strictObject({ name: z.string(), version: z.string() }).optional(),
      files: z.array(DressFile),
      conflicts: z.array(z.strictObject({ path: z.string().min(1), reason: z.string() })),
      blockers: z.array(z.string()),
    })
    .optional(),
});
export type PreflightAnswer = z.infer<typeof PreflightAnswer>;
export type StartRequestInput = z.input<typeof StartRequest>;

/** The engine commands a person sends to a run: every one but `start`. */
export type RunCommandType = Exclude<EngineCommandType, 'start'>;
const RUN_COMMANDS = Object.keys(EngineCommands).filter((t): t is RunCommandType => t !== 'start');
export const isRunCommand = (type: string): type is RunCommandType => (RUN_COMMANDS as string[]).includes(type);

/** `POST /v1/runs/<id>/commands`: one command to the person's run. The body is the engine's to prove. */
export const RunCommand = z.strictObject({
  type: z.string().refine(isRunCommand, { error: `a command type is one of ${RUN_COMMANDS.join(', ')}` }),
  body: z.unknown(),
}).meta({ direction: 'command' });
export type RunCommand = z.infer<typeof RunCommand>;

/** A person's run as the Gateway lists it: what it started, and where the engine has it (none yet: the start did not reach the engine). */
export const MyRun = z.strictObject({
  runId: RunId,
  /** Project and version: absent only for an imported run whose old files named none (GW12). */
  project: z.string().min(1).optional(),
  version: z.number().int().positive().optional(),
  createdAt: z.iso.datetime(),
  /** An imported run (GW12, `import/0`): a record of an old run, never run here. */
  imported: z.literal(true).optional(),
  /**
   * 1.10 (QA P6-4): the engine's store answered it has no such run, while the run belongs to another
   * store (one made after this run started, or not the one it was written to). `engine` is null.
   */
  elsewhere: z.literal(true).optional(),
  engine: RunSummary.nullable(),
});
export type MyRun = z.infer<typeof MyRun>;

/**
 * `GET /v1/runs`: the person's runs, newest first; `before` is the `next` of the page before.
 * 1.10: `only=elsewhere` lists only the runs kept in another engine store, after checking every run of
 * the person's against the engine, and the page says how many there are in all (`count`).
 */
export const MyRunPageQuery = z.strictObject({
  before: RunId.optional(),
  limit: z.coerce.number().int().min(1).max(GATEWAY_LIMITS.page).default(GATEWAY_LIMITS.defaultPage),
  only: z.literal('elsewhere').optional(),
}).meta({ direction: 'command' });
export const MyRunPage = z.strictObject({
  runs: z.array(MyRun).max(GATEWAY_LIMITS.page),
  next: RunId.optional(),
  /** 1.10, with `only`: how many runs match in all. */
  count: z.number().int().nonnegative().optional(),
});
export type MyRunPage = z.infer<typeof MyRunPage>;

/**
 * A call to the Registry through the Gateway (`POST /v1/registry`, gateway/1.1, GW9): the request's
 * type, its contract revision and its body. The Gateway fills the rest of the Registry's envelope
 * (its id, time, who acts and the person's own idempotency key), so a client cannot name another
 * actor. The Registry proves the body by the schema of its type.
 */
export const RegistryCall = z.strictObject({ type: z.string().min(1).max(100), v: z.literal(1), body: z.unknown() }).meta({ direction: 'command' });
export type RegistryCall = z.infer<typeof RegistryCall>;
