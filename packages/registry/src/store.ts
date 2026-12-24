/**
 * The Registry's store contract (ADR-0011). The Registry decides; the store keeps. Every write is
 * one change, done whole or not at all, with its preconditions checked inside the same
 * transaction: the idempotency key is new, and the project is still at the revision the change was
 * worked out from. That is what makes two Registry processes on one store safe (failure model,
 * docs/failure-modes/registry.md).
 *
 * The contract is asynchronous so that a server store (Postgres) fits behind it unchanged; the
 * local store (SQLite through better-sqlite3, ADR-0010) answers at once.
 */
import { RUN_PLAN_FORMAT, type KeptBuild, type ProtectedPart, type Probe, type Problem, type Rebuilt, type RegistryEvent, type RunPlanContract, type WorkflowDocument } from '@flowbench/contracts';

/** Why a version cannot run as it is kept (contracts `Republish`, as this Registry writes it: never the older `build-missing`). */
export type Reason = 'does-not-compile' | 'plan-unreadable';

/** A project as the store keeps it: its summary and where its draft stands. The draft's document is read on its own. */
export interface ProjectRow {
  project: string;
  name: string;
  revision: number;
  latest: number;
  latestHash: string;
  basedOn: number;
  /** ADR-0065: the branch the draft is on. */
  branch: string;
  /** ADR-0066: the parts an agent's save may not change; absent: none. */
  protected?: ProtectedPart[];
  draftHash: string;
  savedAt: string;
  createdAt: string;
  updatedAt: string;
  /** When it was retired (G8), or null while it is live. */
  deletedAt: string | null;
}

/** What a version compiled to: a run plan, or the problems that stop it. */
/** `harness` is the compiled harness's content hash, `sha256:<hex>`, as the compiler gives it. */
/**
 * `rebuilt`: the build was recorded by the one-time upgrade (ADR-0058); `republish`: it cannot run
 * as it is kept, and why (P7-2). A version whose kept plan is in a format this FlowBench cannot read
 * is read as not runnable, with that as its problem until `markRepublish` judges it.
 */
export type Compiled =
  | { runnable: true; plan: RunPlanContract; harness: string; rebuilt?: Rebuilt }
  | { runnable: false; problems: [Problem, ...Problem[]]; republish?: Reason; rebuilt?: Rebuilt };

/** A version without its document: what a list shows. */
export interface VersionHead {
  project: string;
  version: number;
  hash: string;
  note: string;
  publishedAt: string;
  by: string;
  compiler: string;
  runnable: boolean;
  /** From what it compiled to (ADR-0058): its build was recorded by the upgrade, or it must be published again. */
  rebuilt?: Rebuilt;
  republish?: Reason;
  /** ADR-0065: the version its draft started from; absent when it was not recorded. */
  parent?: number;
  /** ADR-0065: the branch it is on. */
  branch: string;
}

export interface VersionRow extends VersionHead {
  doc: WorkflowDocument;
  compiled: Compiled;
  /** Its build, kept under its pin when it is written (ADR-0058); `version()` leaves it out (`build()` reads it). */
  build?: KeptBuild;
}

/** A version's build recorded once, for a version published before builds were kept (ADR-0058). */
export interface Rebuild {
  project: string;
  version: number;
  compiler: string;
  compiled: Compiled;
  build?: KeptBuild;
}

/** Why a plan in `format` cannot run here (P7-2), as a problem a person reads. */
export function unreadablePlan(format: string): Problem {
  return { message: `Its run plan is in the format ${format}, which this FlowBench cannot read (it reads ${RUN_PLAN_FORMAT}).` };
}

/** A version judged once its kept plan is in a format this FlowBench cannot read (P7-2): why it cannot run, and the problems that say so. */
export interface Judged {
  project: string;
  version: number;
  republish: Reason;
  problems: [Problem, ...Problem[]];
}

/** A live project at its newest version, for the catalog. */
export interface CatalogRow {
  project: ProjectRow;
  doc: WorkflowDocument;
  runnable: boolean;
}

/** An event before the store gives it its place in the stream. */
export type EventToWrite = RegistryEvent extends infer E ? (E extends RegistryEvent ? Omit<E, 'seq'> : never) : never;

/** The answer a command gave, kept under its idempotency key with the hash of the request that made it. */
export interface Recalled {
  requestHash: string;
  answer: unknown;
}

/** One change, done whole. */
export interface Write {
  key: string;
  requestHash: string;
  /** What the command answers; kept under `key`, so the same request again gets the same answer. */
  answer: unknown;
  /** When the command was asked (ISO 8601, UTC): the time its key and answer are kept from. */
  at: string;
  /** Keys answered before this time are forgotten in the same transaction, and never replayed (G7). */
  since: string;
  /** The revision the change was worked out from, 'new' when the project must not exist yet, or 'first' when, besides, no live project may exist (the starter project, G18). */
  expected: number | 'new' | 'first';
  /** The project as it is after the change. */
  project: ProjectRow;
  /** Refuse the change when another live project's name has the same `nameKey` as `project.name` (G17). Checked inside the change, so two writes cannot both take one name. */
  uniqueName?: true;
  /** The draft's document after the change, when the change sets it. */
  draft?: { doc: WorkflowDocument; text: string };
  /** Versions the change adds, each with its document's text as sent. */
  versions: ReadonlyArray<{ row: VersionRow; text: string }>;
  /** ADR-0067: the proposal the change publishes, closed in it, at the proposal revision it was worked out from. */
  closeProposal?: { proposal: string; expected: number };
  event: EventToWrite;
}

export type WriteOutcome =
  | { kind: 'written'; seq: number }
  /** The key was used already: what it answered, and the hash of the request that used it. */
  | { kind: 'replay'; recalled: Recalled }
  /** `expected` was 'new' and a project with that id exists, or existed (G8). */
  | { kind: 'taken' }
  /** The project is no longer at `expected`. */
  | { kind: 'stale'; revision: number }
  /** `uniqueName` was asked and another live project has that name: every live project's name, to suggest a free one. */
  | { kind: 'nameTaken'; names: string[] }
  /** `expected` was 'first' and a live project exists: nothing was written. */
  | { kind: 'notFirst' }
  /** ADR-0067: the proposal to close is not open, or not at its expected revision. */
  | { kind: 'proposalMoved' };

/** An open proposal as the store keeps it (ADR-0067); its document is read on its own. */
export interface ProposalRow {
  project: string;
  proposal: string;
  revision: number;
  basedOn: number;
  branch: string;
  hash: string;
  by: string;
  /** Set when a grant opened it. */
  via?: 'grant';
  openedAt: string;
  savedAt: string;
}

/**
 * One change to a proposal, done whole, without moving the project's revision (ADR-0067): opened
 * (`expected: 'new'`), saved, or closed (`row: null`).
 */
export interface ProposalWrite {
  key: string;
  requestHash: string;
  answer: unknown;
  at: string;
  since: string;
  project: string;
  proposal: string;
  expected: number | 'new';
  /** The proposal after the change, or null when it is closed. */
  row: ProposalRow | null;
  /** Its document's text as sent, when the change sets it. */
  text?: string;
  /** For a save that must keep protected parts: the list it was compared against, which must still be the project's. */
  protectedSeen?: readonly ProtectedPart[];
  /** The event it writes, from the project's revision (unmoved). */
  event: (revision: number) => EventToWrite;
}

export type ProposalOutcome =
  | { kind: 'written' }
  | { kind: 'replay'; recalled: Recalled }
  /** The project is retired or not there. */
  | { kind: 'gone' }
  /** The proposal is not open (`revision` absent) or not at `expected`. */
  | { kind: 'stale'; revision?: number }
  /** A new proposal's name is open already. */
  | { kind: 'taken' }
  /** The project holds as many open proposals, or opened with a grant, as it may (G24). */
  | { kind: 'full'; bound: 'proposals' | 'grantProposals' }
  /** The project's protected parts changed since the save was compared against them. */
  | { kind: 'protectedMoved' };

/** A result as the store keeps it (ADR-0064), before it has its id. */
export interface ResultRow {
  project: string;
  version: number;
  harness: string;
  /** What ran, as the runner said (ADR-0064). */
  ran?: { form: 'build' | 'installed'; hash: string; compiler?: string };
  /** What the pin leaves out, as the runner said. */
  context?: Record<string, string>;
  task: string;
  trials: number;
  successes: number;
  tokens?: number;
  usd?: number;
  note?: string;
  link?: string;
  at: string;
  by: string;
}

/** A kept result, with the id the store gave it, and when it was withdrawn if it was. */
export interface KeptResult extends ResultRow {
  id: number;
  withdrawn?: { at: string; by: string; reason: string };
}

/** Withdraw one result, done whole with its answer under its idempotency key. */
export interface WithdrawWrite {
  key: string;
  requestHash: string;
  at: string;
  since: string;
  project: string;
  result: number;
  by: string;
  reason: string;
  answer: (kept: KeptResult) => unknown;
  /** The event a first withdrawal writes (a repeat writes none). */
  event: (kept: KeptResult, revision: number) => EventToWrite;
}

export type WithdrawOutcome =
  | { kind: 'written'; answer: unknown }
  | { kind: 'replay'; recalled: Recalled }
  /** The project is retired or not there, or holds no result with that id. */
  | { kind: 'gone' };

/** A page of the event stream as the store holds it: the events this Registry knows, and the last seq read, which may be one it skipped (ADR-0055: a newer Registry's type). */
export interface EventPage {
  items: RegistryEvent[];
  last: number;
  /** Rows read, known or skipped: fewer than asked means the stream ended. */
  read: number;
}

/** One result recorded, done whole: its row and its answer under its idempotency key. The project's revision does not move. */
export interface ResultWrite {
  key: string;
  requestHash: string;
  /** When the command was asked: the time its key and answer are kept from. */
  at: string;
  /** Keys answered before this time are forgotten in the same transaction (G7). */
  since: string;
  row: ResultRow;
  /** What the command answers, from the kept result: kept under `key`. */
  answer: (kept: KeptResult) => unknown;
  /** The event it writes, from the kept result and the project's revision (unmoved). */
  event: (kept: KeptResult, revision: number) => EventToWrite;
}

export type ResultOutcome =
  | { kind: 'written'; result: KeptResult; answer: unknown }
  | { kind: 'replay'; recalled: Recalled }
  /** The project is retired, or not there. */
  | { kind: 'gone' }
  /** The pin holds as many results, or tasks, as it may (G21): nothing was written. */
  | { kind: 'full'; bound: 'results' | 'tasks' };

/** What one task's results add up to under a pin, before the rate and its interval are worked out. */
export interface TaskTotals {
  task: string;
  /** The value of the context key the totals are split by, when they are and the results say it. */
  group?: string;
  /** How many of these results ran an installed harness, not the version's build. */
  installed: number;
  records: number;
  trials: number;
  successes: number;
  /** Cost totals and the trials of the results that reported them; absent when none did. */
  tokens?: { total: number; trials: number };
  usd?: { total: number; trials: number };
}

/** What two project names are compared by (G17); one rule for the Registry and its clients. */
export { projectNameKey as nameKey } from '@flowbench/contracts';

export interface RegistryStore {
  /** The answer kept under `key`, when it was given at or after `since` (ISO 8601, UTC); an older one is forgotten (G7). */
  recall(key: string, since: string): Promise<Recalled | undefined>;
  /** A project, live or retired. */
  project(project: string): Promise<ProjectRow | undefined>;
  /** Live projects in id order, after `after`, at most `limit`. */
  projects(after: string | undefined, limit: number): Promise<ProjectRow[]>;
  draft(project: string): Promise<WorkflowDocument | undefined>;
  version(project: string, version: number): Promise<VersionRow | undefined>;
  /** Versions newest first, below `before`, at most `limit`. */
  versions(project: string, before: number | undefined, limit: number): Promise<VersionHead[]>;
  /** ADR-0065: each branch a project's versions are on, with its head (newest version), in name order. */
  branches(project: string): Promise<Array<{ branch: string; head: number }>>;
  catalog(after: string | undefined, limit: number): Promise<CatalogRow[]>;
  /** Events after seq `after`, in order, at most `limit` rows; a type this Registry does not know is skipped, its seq still read. */
  events(after: number, limit: number): Promise<EventPage>;
  /** The newest event's seq, 0 when there is none. */
  head(): Promise<number>;
  write(change: Write): Promise<WriteOutcome>;
  /** The build kept under the pin `harness`, or undefined when none is (ADR-0058). */
  build(harness: string): Promise<KeptBuild | undefined>;
  /** Records a version's build and what it compiled to now (the one-time upgrade, ADR-0058); the version's document is never touched. */
  rebuild(r: Rebuild): Promise<void>;
  /** Versions kept as runnable whose plan is in a format this FlowBench cannot read and that are not judged yet (P7-2), in project and version order. */
  unreadablePlans(): Promise<Array<{ project: string; version: number; format: string }>>;
  /** Marks such a version as not runnable, and why; what it compiled to is kept as it was (P7-2). */
  markRepublish(j: Judged): Promise<void>;
  /** What a one-time data fix named `fix` recorded when it was done on this store, or undefined when it was not done yet. */
  fixDone(fix: string): Promise<string | undefined>;
  /** Records that the one-time data fix `fix` is done, with what it did, so it never runs again on this store. */
  markFixDone(fix: string, record: string): Promise<void>;
  /** ADR-0067: a project's open proposals in name order, and one with its document. */
  proposals(project: string): Promise<ProposalRow[]>;
  proposal(project: string, proposal: string): Promise<{ row: ProposalRow; doc: WorkflowDocument } | undefined>;
  /** ADR-0067: one change to a proposal, checked inside one transaction. */
  writeProposal(w: ProposalWrite): Promise<ProposalOutcome>;
  /** Records one result (ADR-0064), checking its key, the project and the bounds inside one transaction. */
  recordResult(w: ResultWrite): Promise<ResultOutcome>;
  /** A project's results under the pin `harness`, newest first, below id `before`, at most `limit`. */
  results(project: string, harness: string, before: number | undefined, limit: number): Promise<KeptResult[]>;
  /** Withdraws one result of a live project (ADR-0064); one already withdrawn answers as it is. */
  withdrawResult(w: WithdrawWrite): Promise<WithdrawOutcome>;
  /** A project's results under the pin `harness` that are not withdrawn, added up per task (and per value of context key `by`), in task order. */
  resultTotals(project: string, harness: string, by?: string): Promise<TaskTotals[]>;
  /** The harness pin a version was built with, whether or not it runs today (a plan this FlowBench cannot read keeps it); undefined when it never had one. */
  pin(project: string, version: number): Promise<string | undefined>;
  /** Whether the store can do its work now (readiness). */
  check(): Promise<Probe>;
  close(): void;
}
