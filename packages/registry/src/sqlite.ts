/**
 * The Registry's own database on one machine: SQLite through better-sqlite3 (ADR-0010, pinned
 * exactly), one file that belongs to the Registry alone (ADR-0008). A server uses the same
 * `RegistryStore` contract over Postgres; nothing else in the Registry changes.
 *
 * Tables:
 * - `projects`: one row per project, with its draft's document. A row is never removed (G8).
 * - `versions`: one row per version, `(project, version)` unique, never changed once written.
 * - `events`: the one stream, `seq` 1, 2, 3 … with no gaps.
 * - `requests`: each command's answer under its idempotency key (G7).
 * - `results`: results recorded against a project's harness pins (ADR-0064), never changed once written.
 *
 * A write is one IMMEDIATE transaction: it takes the write lock first, then checks the key and the
 * revision, then writes everything or nothing. A second process on the same file waits for the
 * lock (G9) and then sees the first one's write.
 */
import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import { KeptBuild, Problem, ProtectedPart, REGISTRY_LIMITS, Rebuilt, RegistryEvent, Republish, RunPlanSchema, WorkflowDocument, isSkipped, readEvent, republishReason, runPlanReadable, type Probe } from '@flowbench/contracts';
import { z } from 'zod';
import {
  nameKey,
  type CatalogRow,
  type Compiled,
  type EventPage,
  type Judged,
  type KeptResult,
  unreadablePlan,
  type ProjectRow,
  type ProposalOutcome,
  type ProposalRow,
  type ProposalWrite,
  type Rebuild,
  type Recalled,
  type RegistryStore,
  type ResultOutcome,
  type ResultWrite,
  type TaskTotals,
  type WithdrawOutcome,
  type WithdrawWrite,
  type VersionHead,
  type VersionRow,
  type Write,
  type WriteOutcome,
} from './store.js';
import { sentenceOf } from './problems.js';

/** The schema this code writes; a database of another version is refused, never guessed at (G9). */
export const SCHEMA_VERSION = '2';

/** How long a write waits for another process's write lock before it fails (G9). */
export const BUSY_TIMEOUT_MS = 5_000;

/** The store holds what it cannot read, or the file is not the Registry's: the reason, said plainly. */
export class RegistryStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RegistryStoreError';
  }
}

// What SQLite gives back is outside input: each row is proven before it is used (R4).
const SchemaRow = z.strictObject({ v: z.string() });
/** The index that lets old request keys be forgotten; it names `requests.at`, which schema 1 lacks. */
const REQUESTS_AT_INDEX = 'CREATE INDEX IF NOT EXISTS requests_at ON requests (at)';
const ProjectSql = z.strictObject({
  project: z.string(),
  name: z.string(),
  revision: z.number().int().min(1),
  latest: z.number().int().min(1),
  latest_hash: z.string(),
  based_on: z.number().int().min(1),
  branch: z.string(),
  protected_parts: z.string().nullable(),
  draft_hash: z.string(),
  saved_at: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
  deleted_at: z.string().nullable(),
});
const HeadSql = z.strictObject({
  project: z.string(),
  version: z.number().int().min(1),
  hash: z.string(),
  note: z.string(),
  published_at: z.string(),
  by_whom: z.string(),
  compiler: z.string(),
  runnable: z.union([z.literal(0), z.literal(1)]),
  parent: z.number().int().min(1).nullable(),
  branch: z.string(),
});
const VersionSql = z.strictObject({ ...HeadSql.shape, doc: z.string(), compiled: z.string() });
const CatalogSql = z.strictObject({ ...ProjectSql.shape, doc: z.string(), runnable: z.union([z.literal(0), z.literal(1)]) });
const TextSql = z.strictObject({ text: z.string() });
const RecallSql = z.strictObject({ request_hash: z.string(), answer: z.string() });
const SeqSql = z.strictObject({ seq: z.number().int().min(0) });
const RevisionSql = z.strictObject({ revision: z.number().int().min(1) });
/** A reason as kept: a store before P7-2 wrote `build-missing` for what is now `does-not-compile`. */
const KeptReason = Republish.transform(republishReason);
const Problems = z.tuple([Problem], Problem);
/** What a version compiled to, in a format this FlowBench reads. */
const Readable = z.discriminatedUnion('runnable', [
  z.strictObject({ runnable: z.literal(true), plan: RunPlanSchema, harness: z.string().regex(/^sha256:[0-9a-f]{64}$/), rebuilt: Rebuilt.exactOptional() }),
  z.strictObject({ runnable: z.literal(false), problems: Problems, republish: KeptReason.exactOptional(), rebuilt: Rebuilt.exactOptional() }),
]);
/**
 * A kept plan in a format this FlowBench cannot read (P7-2): the version was runnable when it was
 * published, by a FlowBench with another plan format. Kept as it was; `markRepublish` adds why it
 * cannot run and the problems that say so, and sets its row not runnable.
 */
const Unreadable = z
  .looseObject({ runnable: z.literal(true), plan: z.looseObject({ format: z.string() }), rebuilt: Rebuilt.optional(), republish: KeptReason.optional(), problems: Problems.optional() })
  .refine((c) => !runPlanReadable(c.plan.format));
/** Only what a version list shows of what it compiled to. */
const KeptMarks = z.looseObject({ rebuilt: Rebuilt.optional(), republish: KeptReason.optional(), plan: z.looseObject({ format: z.string() }).optional() });
const KeptFormat = z.strictObject({ project: z.string(), version: z.number().int().min(1), format: z.string().nullable() });
const BuildSql = z.strictObject({ build: z.string() });

const sentences = (ps: [Problem, ...Problem[]]): [Problem, ...Problem[]] => [sentenceOf(ps[0]), ...ps.slice(1).map(sentenceOf)];

/** What a version compiled to, as the Registry acts on it; `unjudged`: its plan is unreadable and `markRepublish` has not judged it yet. */
function keptOf(text: string, what: string): { compiled: Compiled; unjudged: boolean } {
  const u = Unreadable.safeParse(json(z.unknown(), text, what));
  if (!u.success) {
    const kept = json(Readable, text, what);
    // a problem kept before the rule was a field reads as the sentence alone (problems.ts)
    return { compiled: kept.runnable ? kept : { ...kept, problems: sentences(kept.problems) }, unjudged: false };
  }
  const c = u.data;
  const compiled: Compiled = { runnable: false, problems: c.problems === undefined ? [unreadablePlan(c.plan.format)] : sentences(c.problems), ...(c.republish === undefined ? {} : { republish: c.republish }), ...(c.rebuilt === undefined ? {} : { rebuilt: c.rebuilt }) };
  return { compiled, unjudged: c.republish === undefined };
}

/** What a head shows of what its version compiled to (ADR-0058); a plan this FlowBench cannot read is not runnable (P7-2). */
function marksOf(compiled: string, what: string): Pick<VersionHead, 'rebuilt' | 'republish'> & { readable: boolean } {
  const m = json(KeptMarks, compiled, what);
  return { readable: m.plan === undefined || runPlanReadable(m.plan.format), ...(m.rebuilt === undefined ? {} : { rebuilt: m.rebuilt }), ...(m.republish === undefined ? {} : { republish: m.republish }) };
}

function proven<T>(schema: z.ZodType<T>, row: unknown, what: string): T {
  const r = schema.safeParse(row);
  if (!r.success) throw new RegistryStoreError(`The Registry database gave back ${what} in a shape this Registry does not write: ${r.error.message}`);
  return r.data;
}

function json<T>(schema: z.ZodType<T>, text: string, what: string): T {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch (e) {
    throw new RegistryStoreError(`The Registry database holds ${what} that is not JSON: ${String(e)}`);
  }
  return proven(schema, v, what);
}

const projectOf = (r: z.infer<typeof ProjectSql>): ProjectRow => ({
  project: r.project,
  name: r.name,
  revision: r.revision,
  latest: r.latest,
  latestHash: r.latest_hash,
  basedOn: r.based_on,
  branch: r.branch,
  ...(r.protected_parts === null ? {} : { protected: keptParts(r.protected_parts, r.project) }),
  draftHash: r.draft_hash,
  savedAt: r.saved_at,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  deletedAt: r.deleted_at,
});

/**
 * The protected parts as kept. Read tolerantly: a part of a kind a newer Registry wrote (and was
 * rolled back from) is left out, so the project and the catalog still read; the text must be a list.
 */
function keptParts(text: string, project: string): ProtectedPart[] {
  return json(z.array(z.unknown()), text, `the protected parts of ${project}`).flatMap((p) => {
    const part = ProtectedPart.safeParse(p);
    return part.success ? [part.data] : [];
  });
}

/** A project row as the statements name its columns: the protected parts as JSON text, or null for none. */
const projectParams = (p: ProjectRow): Record<string, unknown> => {
  const { protected: parts, ...rest } = p;
  return { ...rest, protectedParts: partsText(parts) };
};

/** The protected parts as the column keeps them: JSON text, or null for none. */
const partsText = (parts: readonly ProtectedPart[] | undefined): string | null => (parts === undefined || parts.length === 0 ? null : JSON.stringify(parts));

const headOf = (r: z.infer<typeof HeadSql>): VersionHead => ({
  project: r.project,
  version: r.version,
  hash: r.hash,
  note: r.note,
  publishedAt: r.published_at,
  by: r.by_whom,
  compiler: r.compiler,
  runnable: r.runnable === 1,
  ...(r.parent === null ? {} : { parent: r.parent }),
  branch: r.branch,
});

const NameSql = z.strictObject({ name: z.string() });
const ResultSql = z.strictObject({
  id: z.number().int().min(1),
  project: z.string(),
  version: z.number().int().min(1),
  harness: z.string(),
  ran: z.string().nullable(),
  context: z.string().nullable(),
  task: z.string(),
  trials: z.number().int().min(1),
  successes: z.number().int().min(0),
  tokens: z.number().int().min(0).nullable(),
  usd: z.number().min(0).nullable(),
  note: z.string().nullable(),
  link: z.string().nullable(),
  at: z.string(),
  by_whom: z.string(),
  withdrawn: z.string().nullable(),
});
const RESULT_COLUMNS = 'id, project, version, harness, ran, context, task, trials, successes, tokens, usd, note, link, at, by_whom, withdrawn';
const RanJson = z.strictObject({ form: z.enum(['build', 'installed']), hash: z.string(), compiler: z.string().exactOptional() });
const ContextJson = z.record(z.string(), z.string());
const WithdrawnJson = z.strictObject({ at: z.string(), by: z.string(), reason: z.string() });
const resultOf = (r: z.infer<typeof ResultSql>): KeptResult => ({
  id: r.id,
  project: r.project,
  version: r.version,
  harness: r.harness,
  ...(r.ran === null ? {} : { ran: json(RanJson, r.ran, `what ran for result ${String(r.id)}`) }),
  ...(r.context === null ? {} : { context: json(ContextJson, r.context, `the context of result ${String(r.id)}`) }),
  task: r.task,
  trials: r.trials,
  successes: r.successes,
  ...(r.tokens === null ? {} : { tokens: r.tokens }),
  ...(r.usd === null ? {} : { usd: r.usd }),
  ...(r.note === null ? {} : { note: r.note }),
  ...(r.link === null ? {} : { link: r.link }),
  at: r.at,
  by: r.by_whom,
  ...(r.withdrawn === null ? {} : { withdrawn: json(WithdrawnJson, r.withdrawn, `the withdrawal of result ${String(r.id)}`) }),
});
const CountSql = z.strictObject({ n: z.number().int().min(0) });
const PROPOSAL_COLUMNS = 'project, proposal, revision, based_on, branch, draft_hash, by_whom, via, opened_at, saved_at';
const ProposalSql = z.strictObject({
  project: z.string(),
  proposal: z.string(),
  revision: z.number().int().min(1),
  based_on: z.number().int().min(1),
  branch: z.string(),
  draft_hash: z.string(),
  by_whom: z.string(),
  via: z.literal('grant').nullable(),
  opened_at: z.string(),
  saved_at: z.string(),
});
const ProposalDocSql = z.strictObject({ ...ProposalSql.shape, draft_doc: z.string() });
const proposalOf = (r: z.infer<typeof ProposalSql>): ProposalRow => ({
  project: r.project,
  proposal: r.proposal,
  revision: r.revision,
  basedOn: r.based_on,
  branch: r.branch,
  hash: r.draft_hash,
  by: r.by_whom,
  ...(r.via === null ? {} : { via: r.via }),
  openedAt: r.opened_at,
  savedAt: r.saved_at,
});
const TotalsSql = z.strictObject({
  task: z.string(),
  grp: z.string().nullable(),
  installed: z.number().int().min(0),
  records: z.number().int().min(1),
  trials: z.number().int().min(1),
  successes: z.number().int().min(0),
  tokens: z.number().min(0).nullable(),
  token_trials: z.number().int().min(0).nullable(),
  usd: z.number().min(0).nullable(),
  usd_trials: z.number().int().min(0).nullable(),
});
const costOf = (total: number | null, trials: number | null): { total: number; trials: number } | undefined => (total === null || trials === null || trials === 0 ? undefined : { total, trials });
const PROJECT_COLUMNS = 'project, name, revision, latest, latest_hash, based_on, branch, protected_parts, draft_hash, saved_at, created_at, updated_at, deleted_at';
const HEAD_COLUMNS = 'project, version, hash, note, published_at, by_whom, compiler, runnable, parent, branch';

export class SqliteRegistryStore implements RegistryStore {
  private readonly db: Database.Database;
  private readonly keepBuild: (harness: string, build: KeptBuild) => void;
  private readonly writeAll: (change: Write) => WriteOutcome;
  private readonly writeProposalTx: (w: ProposalWrite) => ProposalOutcome;
  private readonly writeResult: (w: ResultWrite) => ResultOutcome;
  private readonly writeWithdraw: (w: WithdrawWrite) => WithdrawOutcome;

  /**
   * `path`: the Registry's database file, or `:memory:` (tests). `opts.now`, the service's clock, lets a
   * schema 1 file be upgraded in place (G9); without it such a file is refused by name.
   */
  constructor(
    private readonly path: string,
    opts: { now?: () => string } = {},
  ) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path, { timeout: BUSY_TIMEOUT_MS });
    try {
      this.db.pragma('journal_mode = WAL');
      this.db.pragma('synchronous = FULL');
      this.db.pragma('foreign_keys = ON');
      // one transaction: one sync to disk, not one per statement (each would wait on the disk, slow on Windows)
      this.db.transaction(() => {
        this.db.exec(`
        CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
        INSERT OR IGNORE INTO meta (k, v) VALUES ('schema', '${SCHEMA_VERSION}');
        INSERT OR IGNORE INTO meta (k, v) VALUES ('service', 'registry');
        CREATE TABLE IF NOT EXISTS projects (
          project     TEXT    PRIMARY KEY,
          name        TEXT    NOT NULL,
          revision    INTEGER NOT NULL CHECK (revision > 0),
          latest      INTEGER NOT NULL CHECK (latest > 0),
          latest_hash TEXT    NOT NULL,
          based_on    INTEGER NOT NULL CHECK (based_on > 0 AND based_on <= latest),
          branch      TEXT    NOT NULL DEFAULT 'main',
          protected_parts TEXT,
          draft_hash  TEXT    NOT NULL,
          draft_doc   TEXT    NOT NULL,
          saved_at    TEXT    NOT NULL,
          created_at  TEXT    NOT NULL,
          updated_at  TEXT    NOT NULL,
          deleted_at  TEXT
        ) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS versions (
          project      TEXT    NOT NULL REFERENCES projects (project),
          version      INTEGER NOT NULL CHECK (version > 0),
          hash         TEXT    NOT NULL,
          note         TEXT    NOT NULL,
          published_at TEXT    NOT NULL,
          by_whom      TEXT    NOT NULL,
          compiler     TEXT    NOT NULL,
          runnable     INTEGER NOT NULL CHECK (runnable IN (0, 1)),
          compiled     TEXT    NOT NULL,
          doc          TEXT    NOT NULL,
          parent       INTEGER CHECK (parent IS NULL OR (parent > 0 AND parent < version)),
          branch       TEXT    NOT NULL DEFAULT 'main',
          PRIMARY KEY (project, version)
        ) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS builds (
          harness TEXT PRIMARY KEY,
          build   TEXT NOT NULL
        ) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS events (
          seq  INTEGER PRIMARY KEY CHECK (seq > 0),
          id   TEXT    NOT NULL UNIQUE,
          body TEXT    NOT NULL
        );
        CREATE TABLE IF NOT EXISTS requests (
          key          TEXT PRIMARY KEY,
          request_hash TEXT NOT NULL,
          answer       TEXT NOT NULL,
          at           TEXT NOT NULL
        ) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS results (
          id        INTEGER PRIMARY KEY AUTOINCREMENT,
          project   TEXT    NOT NULL REFERENCES projects (project),
          version   INTEGER NOT NULL CHECK (version > 0),
          harness   TEXT    NOT NULL,
          ran       TEXT,
          context   TEXT,
          task      TEXT    NOT NULL,
          trials    INTEGER NOT NULL CHECK (trials > 0),
          successes INTEGER NOT NULL CHECK (successes >= 0 AND successes <= trials),
          tokens    INTEGER CHECK (tokens IS NULL OR tokens >= 0),
          usd       REAL    CHECK (usd IS NULL OR usd >= 0),
          note      TEXT,
          link      TEXT,
          at        TEXT    NOT NULL,
          by_whom   TEXT    NOT NULL,
          withdrawn TEXT
        );
        CREATE INDEX IF NOT EXISTS results_pin ON results (project, harness, id);
        CREATE INDEX IF NOT EXISTS results_task ON results (project, harness, task);
        CREATE TABLE IF NOT EXISTS proposals (
          project    TEXT    NOT NULL REFERENCES projects (project),
          proposal   TEXT    NOT NULL,
          revision   INTEGER NOT NULL CHECK (revision > 0),
          based_on   INTEGER NOT NULL CHECK (based_on > 0),
          branch     TEXT    NOT NULL,
          draft_hash TEXT    NOT NULL,
          draft_doc  TEXT    NOT NULL,
          by_whom    TEXT    NOT NULL,
          via        TEXT    CHECK (via IS NULL OR via = 'grant'),
          opened_at  TEXT    NOT NULL,
          saved_at   TEXT    NOT NULL,
          PRIMARY KEY (project, proposal)
        ) WITHOUT ROWID;
      `);
        // a new file gets its index in the same commit (FLOW-117); an older file's tables lack the column it names, so it gets it below, once its schema is proven
        if (proven(SchemaRow, this.db.prepare(`SELECT v FROM meta WHERE k = 'schema'`).get(), 'its schema version').v === SCHEMA_VERSION) this.db.exec(REQUESTS_AT_INDEX);
      })();
      let schema = proven(SchemaRow, this.db.prepare(`SELECT v FROM meta WHERE k = 'schema'`).get(), 'its schema version').v;
      const service = proven(SchemaRow, this.db.prepare(`SELECT v FROM meta WHERE k = 'service'`).get(), 'the service it belongs to').v;
      if (service !== 'registry') throw new RegistryStoreError(`The database ${path} belongs to the ${service} service, not the Registry. Each service keeps its own database.`);
      if (schema === '1' && opts.now !== undefined) schema = this.upgradeFrom1(path, opts.now());
      if (schema !== SCHEMA_VERSION) throw new RegistryStoreError(`The Registry database ${path} has schema ${schema}; this Registry reads schema ${SCHEMA_VERSION}.`);
      // After the schema is proven: an older file's tables lack the columns this index names (a new file has it already, and this writes nothing).
      this.db.exec(REQUESTS_AT_INDEX);
      this.addBranchColumns();
    } catch (e) {
      this.db.close();
      throw e;
    }

    const recall = this.db.prepare('SELECT request_hash, answer FROM requests WHERE key = ? AND at >= ?');
    const forget = this.db.prepare('DELETE FROM requests WHERE at < ?');
    const revision = this.db.prepare('SELECT revision FROM projects WHERE project = ?');
    const lastSeq = this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM events');
    const anyLive = this.db.prepare('SELECT 1 AS one FROM projects WHERE deleted_at IS NULL LIMIT 1');
    const otherNames = this.db.prepare('SELECT name FROM projects WHERE deleted_at IS NULL AND project != ?');
    const insertProject = this.db.prepare(
      `INSERT INTO projects (${PROJECT_COLUMNS}, draft_doc) VALUES (@project, @name, @revision, @latest, @latestHash, @basedOn, @branch, @protectedParts, @draftHash, @savedAt, @createdAt, @updatedAt, @deletedAt, @draftDoc)`,
    );
    const updateProject = this.db.prepare(
      `UPDATE projects SET name = @name, revision = @revision, latest = @latest, latest_hash = @latestHash, based_on = @basedOn, branch = @branch, protected_parts = @protectedParts, draft_hash = @draftHash, saved_at = @savedAt, updated_at = @updatedAt, deleted_at = @deletedAt WHERE project = @project AND revision = @expected`,
    );
    const updateDraft = this.db.prepare('UPDATE projects SET draft_doc = ? WHERE project = ?');
    const proposalRevision = this.db.prepare('SELECT revision FROM proposals WHERE project = ? AND proposal = ?');
    const deleteProposal = this.db.prepare('DELETE FROM proposals WHERE project = ? AND proposal = ?');
    const deleteProposals = this.db.prepare('DELETE FROM proposals WHERE project = ?');
    const insertVersion = this.db.prepare(
      `INSERT INTO versions (${HEAD_COLUMNS}, compiled, doc) VALUES (@project, @version, @hash, @note, @publishedAt, @by, @compiler, @runnable, @parent, @branch, @compiled, @doc)`,
    );
    const insertEvent = this.db.prepare('INSERT INTO events (seq, id, body) VALUES (?, ?, ?)');
    // OR IGNORE: a build is content-addressed by its pin, so one already kept is the same build
    const insertBuild = this.db.prepare('INSERT OR IGNORE INTO builds (harness, build) VALUES (?, ?)');
    this.keepBuild = (harness, build) => insertBuild.run(harness, JSON.stringify(build));
    const insertRequest = this.db.prepare('INSERT INTO requests (key, request_hash, answer, at) VALUES (?, ?, ?, ?)');

    const tx = this.db.transaction((change: Write): WriteOutcome => {
      forget.run(change.since);
      const kept = recall.get(change.key, change.since);
      if (kept !== undefined) {
        const r = proven(RecallSql, kept, `the answer kept for a request key`);
        return { kind: 'replay', recalled: { requestHash: r.request_hash, answer: json(z.unknown(), r.answer, 'a kept answer') } };
      }
      if (change.expected === 'first' && anyLive.get() !== undefined) return { kind: 'notFirst' };
      const now = revision.get(change.project.project);
      const p = change.project;
      if (change.uniqueName) {
        const names = otherNames.all(p.project).map((r) => proven(NameSql, r, 'a project name').name);
        const want = nameKey(p.name);
        if (names.some((n) => nameKey(n) === want)) return { kind: 'nameTaken', names };
      }
      if (change.expected === 'new' || change.expected === 'first') {
        if (now !== undefined) return { kind: 'taken' };
        if (change.draft === undefined) throw new RegistryStoreError(`A new project (${p.project}) must come with its draft.`);
        insertProject.run({ ...projectParams(p), draftDoc: change.draft.text });
      } else {
        if (now === undefined) throw new RegistryStoreError(`Project ${p.project} is not in the database, so it cannot change from revision ${String(change.expected)}.`);
        const at = proven(RevisionSql, now, `the revision of ${p.project}`).revision;
        if (at !== change.expected) return { kind: 'stale', revision: at };
        // ADR-0067: checked before anything is written, so a refusal leaves the transaction empty
        if (change.closeProposal !== undefined) {
          const open = proposalRevision.get(p.project, change.closeProposal.proposal);
          if (open === undefined || proven(RevisionSql, open, 'a proposal revision').revision !== change.closeProposal.expected) return { kind: 'proposalMoved' };
        }
        const changed = updateProject.run({ ...projectParams(p), expected: change.expected }).changes;
        if (changed !== 1) throw new RegistryStoreError(`Project ${p.project} changed ${String(changed)} rows where one was expected.`);
        if (change.draft !== undefined) updateDraft.run(change.draft.text, p.project);
        if (change.closeProposal !== undefined) deleteProposal.run(p.project, change.closeProposal.proposal);
        // ADR-0067 item 7: a retired project's proposals go with it, in the same write
        if (p.deletedAt !== null) deleteProposals.run(p.project);
      }
      for (const { row, text } of change.versions) {
        const { build, rebuilt: _r, republish: _p, ...head } = row;
        const compiled: Compiled = row.compiled;
        if (build !== undefined) {
          if (!compiled.runnable) throw new RegistryStoreError(`Version ${String(row.version)} of ${row.project} comes with a build but does not compile.`);
          this.keepBuild(compiled.harness, build);
        }
        insertVersion.run({ ...head, parent: head.parent ?? null, runnable: row.runnable ? 1 : 0, compiled: JSON.stringify(compiled), doc: text });
      }
      const seq = proven(SeqSql, lastSeq.get(), 'the last event seq').seq + 1;
      insertEvent.run(seq, change.event.id, JSON.stringify({ ...change.event, seq }));
      insertRequest.run(change.key, change.requestHash, JSON.stringify(change.answer), change.at);
      return { kind: 'written', seq };
    });
    this.writeAll = (change) => tx.immediate(change);

    const liveProject = this.db.prepare('SELECT revision, protected_parts FROM projects WHERE project = ? AND deleted_at IS NULL');
    const LiveSql = z.strictObject({ revision: z.number().int().min(1), protected_parts: z.string().nullable() });
    const countProposals = this.db.prepare('SELECT COUNT(*) AS n FROM proposals WHERE project = ?');
    const countGrantProposals = this.db.prepare(`SELECT COUNT(*) AS n FROM proposals WHERE project = ? AND via = 'grant'`);
    const insertProposal = this.db.prepare(
      `INSERT INTO proposals (${PROPOSAL_COLUMNS}, draft_doc) VALUES (@project, @proposal, @revision, @basedOn, @branch, @hash, @by, @via, @openedAt, @savedAt, @doc)`,
    );
    const updateProposal = this.db.prepare('UPDATE proposals SET revision = @revision, draft_hash = @hash, saved_at = @savedAt WHERE project = @project AND proposal = @proposal AND revision = @expected');
    const updateProposalDoc = this.db.prepare('UPDATE proposals SET draft_doc = ? WHERE project = ? AND proposal = ?');
    const proposalTx = this.db.transaction((w: ProposalWrite): ProposalOutcome => {
      forget.run(w.since);
      const kept = recall.get(w.key, w.since);
      if (kept !== undefined) {
        const r = proven(RecallSql, kept, `the answer kept for a request key`);
        return { kind: 'replay', recalled: { requestHash: r.request_hash, answer: json(z.unknown(), r.answer, 'a kept answer') } };
      }
      const live = liveProject.get(w.project);
      if (live === undefined) return { kind: 'gone' };
      const project = proven(LiveSql, live, `project ${w.project}`);
      const open = proposalRevision.get(w.project, w.proposal);
      const at = open === undefined ? undefined : proven(RevisionSql, open, 'a proposal revision').revision;
      if (w.expected === 'new') {
        if (at !== undefined) return { kind: 'taken' };
        if (proven(CountSql, countProposals.get(w.project), 'a count of proposals').n >= REGISTRY_LIMITS.proposals) return { kind: 'full', bound: 'proposals' };
        if (w.row?.via === 'grant' && proven(CountSql, countGrantProposals.get(w.project), 'a count of proposals').n >= REGISTRY_LIMITS.grantProposals) return { kind: 'full', bound: 'grantProposals' };
      } else if (at !== w.expected) return at === undefined ? { kind: 'stale' } : { kind: 'stale', revision: at };
      // compared as this Registry reads the list (a kind it does not know is left out, as when it was compared)
      if (w.protectedSeen !== undefined && JSON.stringify(project.protected_parts === null ? [] : keptParts(project.protected_parts, w.project)) !== JSON.stringify(w.protectedSeen)) return { kind: 'protectedMoved' };
      const row = w.row;
      if (row === null) deleteProposal.run(w.project, w.proposal);
      else if (w.expected === 'new') {
        if (w.text === undefined) throw new RegistryStoreError(`A new proposal (${w.proposal}) must come with its document.`);
        insertProposal.run({ ...row, via: row.via ?? null, doc: w.text });
      } else {
        const changed = updateProposal.run({ project: w.project, proposal: w.proposal, revision: row.revision, hash: row.hash, savedAt: row.savedAt, expected: w.expected }).changes;
        if (changed !== 1) throw new RegistryStoreError(`Proposal ${w.proposal} of ${w.project} changed ${String(changed)} rows where one was expected.`);
        if (w.text !== undefined) updateProposalDoc.run(w.text, w.project, w.proposal);
      }
      const event = w.event(project.revision);
      const seq = proven(SeqSql, lastSeq.get(), 'the last event seq').seq + 1;
      insertEvent.run(seq, event.id, JSON.stringify({ ...event, seq }));
      insertRequest.run(w.key, w.requestHash, JSON.stringify(w.answer), w.at);
      return { kind: 'written' };
    });
    this.writeProposalTx = (w) => proposalTx.immediate(w);

    const liveRevision = this.db.prepare('SELECT revision FROM projects WHERE project = ? AND deleted_at IS NULL');
    const pinCount = this.db.prepare('SELECT COUNT(*) AS n FROM results WHERE project = ? AND harness = ?');
    const resultById = this.db.prepare(`SELECT ${RESULT_COLUMNS} FROM results WHERE project = ? AND id = ?`);
    const markWithdrawn = this.db.prepare('UPDATE results SET withdrawn = ? WHERE project = ? AND id = ? AND withdrawn IS NULL');
    const pinTasks = this.db.prepare('SELECT COUNT(DISTINCT task) AS n FROM results WHERE project = ? AND harness = ?');
    const taskKnown = this.db.prepare('SELECT 1 AS one FROM results WHERE project = ? AND harness = ? AND task = ? LIMIT 1');
    const insertResult = this.db.prepare(
      'INSERT INTO results (project, version, harness, ran, context, task, trials, successes, tokens, usd, note, link, at, by_whom) VALUES (@project, @version, @harness, @ran, @context, @task, @trials, @successes, @tokens, @usd, @note, @link, @at, @by)',
    );
    const resultTx = this.db.transaction((w: ResultWrite): ResultOutcome => {
      forget.run(w.since);
      const kept = recall.get(w.key, w.since);
      if (kept !== undefined) {
        const r = proven(RecallSql, kept, `the answer kept for a request key`);
        return { kind: 'replay', recalled: { requestHash: r.request_hash, answer: json(z.unknown(), r.answer, 'a kept answer') } };
      }
      const row = w.row;
      const live = liveRevision.get(row.project);
      if (live === undefined) return { kind: 'gone' };
      const rev = proven(RevisionSql, live, `the revision of ${row.project}`).revision;
      if (proven(CountSql, pinCount.get(row.project, row.harness), 'a count of results').n >= REGISTRY_LIMITS.results) return { kind: 'full', bound: 'results' };
      if (taskKnown.get(row.project, row.harness, row.task) === undefined && proven(CountSql, pinTasks.get(row.project, row.harness), 'a count of tasks').n >= REGISTRY_LIMITS.resultTasks) return { kind: 'full', bound: 'tasks' };
      const id = Number(
        insertResult.run({
          ...row,
          ran: row.ran === undefined ? null : JSON.stringify(row.ran),
          context: row.context === undefined ? null : JSON.stringify(row.context),
          tokens: row.tokens ?? null,
          usd: row.usd ?? null,
          note: row.note ?? null,
          link: row.link ?? null,
        }).lastInsertRowid,
      );
      const result: KeptResult = { id, ...row };
      const event = w.event(result, rev);
      const seq = proven(SeqSql, lastSeq.get(), 'the last event seq').seq + 1;
      insertEvent.run(seq, event.id, JSON.stringify({ ...event, seq }));
      const answer = w.answer(result);
      insertRequest.run(w.key, w.requestHash, JSON.stringify(answer), w.at);
      return { kind: 'written', result, answer };
    });
    this.writeResult = (w) => resultTx.immediate(w);

    const withdrawTx = this.db.transaction((w: WithdrawWrite): WithdrawOutcome => {
      forget.run(w.since);
      const kept = recall.get(w.key, w.since);
      if (kept !== undefined) {
        const r = proven(RecallSql, kept, `the answer kept for a request key`);
        return { kind: 'replay', recalled: { requestHash: r.request_hash, answer: json(z.unknown(), r.answer, 'a kept answer') } };
      }
      const live = liveRevision.get(w.project);
      if (live === undefined) return { kind: 'gone' };
      const rev = proven(RevisionSql, live, `the revision of ${w.project}`).revision;
      const row = resultById.get(w.project, w.result);
      if (row === undefined) return { kind: 'gone' };
      let result = resultOf(proven(ResultSql, row, `result ${String(w.result)} of ${w.project}`));
      // once withdrawn it stays as it was withdrawn: a second withdrawal changes nothing
      if (result.withdrawn === undefined) {
        const withdrawn = { at: w.at, by: w.by, reason: w.reason };
        const changed = markWithdrawn.run(JSON.stringify(withdrawn), w.project, w.result).changes;
        if (changed !== 1) throw new RegistryStoreError(`Withdrawing result ${String(w.result)} of ${w.project} changed ${String(changed)} rows where one was expected.`);
        result = { ...result, withdrawn };
        const event = w.event(result, rev);
        const seq = proven(SeqSql, lastSeq.get(), 'the last event seq').seq + 1;
        insertEvent.run(seq, event.id, JSON.stringify({ ...event, seq }));
      }
      const answer = w.answer(result);
      insertRequest.run(w.key, w.requestHash, JSON.stringify(answer), w.at);
      return { kind: 'written', answer };
    });
    this.writeWithdraw = (w) => withdrawTx.immediate(w);
  }

  /**
   * ADR-0065: a file from before branches gains `versions.parent` (null: not recorded) and
   * `versions.branch`, `projects.branch` (`main`, the one line they were). Additive columns, so the
   * schema number stays: a Registry from before reads the file as it did. ADR-0066 adds
   * `projects.protected_parts` (null: none) the same way. Another process that added
   * them first is seen inside the write lock.
   */
  private addBranchColumns(): void {
    const has = (table: string, column: string): boolean => (this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some((c) => c.name === column);
    if (has('versions', 'parent') && has('projects', 'branch') && has('projects', 'protected_parts')) return;
    this.db
      .transaction((): void => {
        if (!has('versions', 'parent')) this.db.exec('ALTER TABLE versions ADD COLUMN parent INTEGER CHECK (parent IS NULL OR (parent > 0 AND parent < version))');
        if (!has('versions', 'branch')) this.db.exec(`ALTER TABLE versions ADD COLUMN branch TEXT NOT NULL DEFAULT 'main'`);
        if (!has('projects', 'branch')) this.db.exec(`ALTER TABLE projects ADD COLUMN branch TEXT NOT NULL DEFAULT 'main'`);
        if (!has('projects', 'protected_parts')) this.db.exec('ALTER TABLE projects ADD COLUMN protected_parts TEXT');
      })
      .immediate();
  }

  /**
   * Schema 1 to 2 (G9): request keys gain the time they were given. A key kept from schema 1 counts
   * from the upgrade, so it is replayed for KEY_DAYS more and then forgotten, as every key is. A copy of
   * the schema 1 file is kept beside it first (`<file>.schema-1.bak`). Another process that upgraded
   * first is seen inside the write lock, and nothing is done twice.
   */
  private upgradeFrom1(path: string, at: string): string {
    const copy = `${path}.schema-1.bak`;
    if (path !== ':memory:' && !existsSync(copy)) this.db.prepare('VACUUM INTO ?').run(copy);
    const upgrade = this.db.transaction((): void => {
      if (proven(SchemaRow, this.db.prepare(`SELECT v FROM meta WHERE k = 'schema'`).get(), 'its schema version').v !== '1') return;
      this.db.exec(`ALTER TABLE requests ADD COLUMN at TEXT NOT NULL DEFAULT ''`);
      this.db.prepare('UPDATE requests SET at = ?').run(at);
      this.db.prepare(`UPDATE meta SET v = ? WHERE k = 'schema'`).run(SCHEMA_VERSION);
    });
    upgrade.immediate();
    return proven(SchemaRow, this.db.prepare(`SELECT v FROM meta WHERE k = 'schema'`).get(), 'its schema version').v;
  }

  recall(key: string, since: string): Promise<Recalled | undefined> {
    return settle(() => {
      const row = this.db.prepare('SELECT request_hash, answer FROM requests WHERE key = ? AND at >= ?').get(key, since);
      if (row === undefined) return undefined;
      const r = proven(RecallSql, row, 'the answer kept for a request key');
      return { requestHash: r.request_hash, answer: json(z.unknown(), r.answer, 'a kept answer') };
    });
  }

  project(project: string): Promise<ProjectRow | undefined> {
    return settle(() => {
      const row = this.db.prepare(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE project = ?`).get(project);
      return row === undefined ? undefined : projectOf(proven(ProjectSql, row, `project ${project}`));
    });
  }

  projects(after: string | undefined, limit: number): Promise<ProjectRow[]> {
    return settle(() =>
      this.db
        .prepare(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE deleted_at IS NULL AND project > ? ORDER BY project LIMIT ?`)
        .all(after ?? '', limit)
        .map((row) => projectOf(proven(ProjectSql, row, 'a project'))),
    );
  }

  draft(project: string): Promise<WorkflowDocument | undefined> {
    return settle(() => {
      const row = this.db.prepare('SELECT draft_doc AS text FROM projects WHERE project = ?').get(project);
      return row === undefined ? undefined : json(WorkflowDocument, proven(TextSql, row, `the draft of ${project}`).text, `the draft of ${project}`);
    });
  }

  version(project: string, version: number): Promise<VersionRow | undefined> {
    return settle(() => {
      const row = this.db.prepare(`SELECT ${HEAD_COLUMNS}, compiled, doc FROM versions WHERE project = ? AND version = ?`).get(project, version);
      if (row === undefined) return undefined;
      const what = `version ${String(version)} of ${project}`;
      const r = proven(VersionSql, row, what);
      const { compiled, unjudged } = keptOf(r.compiled, `what ${what} compiled to`);
      // an unjudged unreadable plan is still marked runnable in its row: `markRepublish` sets it
      if (compiled.runnable !== (r.runnable === 1) && !unjudged) throw new RegistryStoreError(`The Registry database says ${what} is ${r.runnable === 1 ? '' : 'not '}runnable, but keeps ${compiled.runnable ? 'a plan' : 'problems'} for it.`);
      const { rebuilt } = compiled;
      const republish = compiled.runnable ? undefined : compiled.republish;
      return { ...headOf(r), runnable: compiled.runnable, ...(rebuilt === undefined ? {} : { rebuilt }), ...(republish === undefined ? {} : { republish }), doc: json(WorkflowDocument, r.doc, `the document of ${what}`), compiled };
    });
  }

  versions(project: string, before: number | undefined, limit: number): Promise<VersionHead[]> {
    return settle(() =>
      this.db
        .prepare(`SELECT ${HEAD_COLUMNS}, compiled FROM versions WHERE project = ? AND version < ? ORDER BY version DESC LIMIT ?`)
        .all(project, before ?? Number.MAX_SAFE_INTEGER, limit)
        .map((row) => {
          const r = proven(z.strictObject({ ...HeadSql.shape, compiled: z.string() }), row, `a version of ${project}`);
          const { readable, ...marks } = marksOf(r.compiled, `what v${String(r.version)} of ${project} compiled to`);
          return { ...headOf(r), ...(readable ? {} : { runnable: false }), ...marks };
        }),
    );
  }

  branches(project: string): Promise<Array<{ branch: string; head: number }>> {
    return settle(() =>
      this.db
        .prepare('SELECT branch, MAX(version) AS head FROM versions WHERE project = ? GROUP BY branch ORDER BY branch')
        .all(project)
        .map((row) => proven(z.strictObject({ branch: z.string(), head: z.number().int().min(1) }), row, `a branch of ${project}`)),
    );
  }

  catalog(after: string | undefined, limit: number): Promise<CatalogRow[]> {
    const columns = PROJECT_COLUMNS.split(', ')
      .map((c) => `p.${c}`)
      .join(', ');
    return settle(() =>
      this.db
        .prepare(`SELECT ${columns}, v.doc, v.runnable FROM projects p JOIN versions v ON v.project = p.project AND v.version = p.latest WHERE p.deleted_at IS NULL AND p.project > ? ORDER BY p.project LIMIT ?`)
        .all(after ?? '', limit)
        .map((row) => {
          const r = proven(CatalogSql, row, 'a catalog entry');
          return { project: projectOf(r), doc: json(WorkflowDocument, r.doc, `the newest version of ${r.project}`), runnable: r.runnable === 1 };
        }),
    );
  }

  head(): Promise<number> {
    return settle(() => proven(SeqSql, this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM events').get(), 'the last event seq').seq);
  }

  events(after: number, limit: number): Promise<EventPage> {
    return settle(() => {
      const rows = this.db.prepare('SELECT seq, body FROM events WHERE seq > ? ORDER BY seq LIMIT ?').all(after, limit);
      const items: RegistryEvent[] = [];
      let last = after;
      for (const row of rows) {
        const r = proven(z.strictObject({ seq: z.number().int().min(1), body: z.string() }), row, 'an event');
        const what = `event ${String(r.seq)}`;
        // ADR-0055: a type a newer Registry wrote is skipped, its place in the stream still kept
        const read = readEvent(RegistryEvent, json(z.unknown(), r.body, what));
        if (!read.ok) throw new RegistryStoreError(`The Registry database holds ${what} in a shape this Registry does not write: ${read.error.message}`);
        const seq = isSkipped(read.value) ? json(z.looseObject({ seq: z.number().int() }), r.body, what).seq : read.value.seq;
        const expected = last + 1;
        if (seq !== r.seq || r.seq !== expected) throw new RegistryStoreError(`The Registry's events skip or repeat: seq ${String(expected)} was expected, the database holds ${String(r.seq)} (its body says ${String(seq)}).`);
        if (!isSkipped(read.value)) items.push(read.value);
        last = r.seq;
      }
      return { items, last, read: rows.length };
    });
  }

  build(harness: string): Promise<KeptBuild | undefined> {
    return settle(() => {
      const row = this.db.prepare('SELECT build FROM builds WHERE harness = ?').get(harness);
      return row === undefined ? undefined : json(KeptBuild, proven(BuildSql, row, `the build of ${harness}`).build, `the build of ${harness}`);
    });
  }

  rebuild(r: Rebuild): Promise<void> {
    return settle(() => {
      const what = `version ${String(r.version)} of ${r.project}`;
      this.db.transaction(() => {
        if (r.build !== undefined) {
          if (!r.compiled.runnable) throw new RegistryStoreError(`The build of ${what} comes with a compile that does not run.`);
          this.keepBuild(r.compiled.harness, r.build);
        }
        const changed = this.db
          .prepare('UPDATE versions SET compiler = ?, runnable = ?, compiled = ? WHERE project = ? AND version = ?')
          .run(r.compiler, r.compiled.runnable ? 1 : 0, JSON.stringify(r.compiled), r.project, r.version).changes;
        if (changed !== 1) throw new RegistryStoreError(`Recording the build of ${what} changed ${String(changed)} rows where one was expected.`);
      }).immediate();
    });
  }

  unreadablePlans(): Promise<Array<{ project: string; version: number; format: string }>> {
    return settle(() =>
      this.db
        .prepare("SELECT project, version, json_extract(compiled, '$.plan.format') AS format FROM versions WHERE runnable = 1 ORDER BY project, version")
        .all()
        .map((row) => proven(KeptFormat, row, 'the plan format of a runnable version'))
        .flatMap((r) => (r.format === null || !runPlanReadable(r.format) ? [{ project: r.project, version: r.version, format: r.format ?? 'none' }] : [])),
    );
  }

  markRepublish(j: Judged): Promise<void> {
    return settle(() => {
      const what = `version ${String(j.version)} of ${j.project}`;
      this.db.transaction(() => {
        const row = this.db.prepare('SELECT compiled FROM versions WHERE project = ? AND version = ? AND runnable = 1').get(j.project, j.version);
        if (row === undefined) throw new RegistryStoreError(`${what} is not kept as runnable, so it has no unreadable plan to mark.`);
        const text = proven(z.strictObject({ compiled: z.string() }), row, `what ${what} compiled to`).compiled;
        const obj = json(z.record(z.string(), z.unknown()), text, `what ${what} compiled to`);
        const kept = proven(Unreadable, obj, `the unreadable plan of ${what}`);
        const changed = this.db
          .prepare('UPDATE versions SET runnable = 0, compiled = ? WHERE project = ? AND version = ? AND runnable = 1')
          .run(JSON.stringify({ ...obj, republish: j.republish, problems: j.problems }), j.project, j.version).changes;
        if (changed !== 1) throw new RegistryStoreError(`Marking ${what} (plan ${kept.plan.format}) changed ${String(changed)} rows where one was expected.`);
      }).immediate();
    });
  }

  fixDone(fix: string): Promise<string | undefined> {
    return settle(() => {
      const row = this.db.prepare('SELECT v FROM meta WHERE k = ?').get(`fix:${fix}`);
      return row === undefined ? undefined : proven(SchemaRow, row, `the record of fix ${fix}`).v;
    });
  }

  markFixDone(fix: string, record: string): Promise<void> {
    return settle(() => {
      // OR IGNORE: a second process that did the same fix meanwhile keeps the first record.
      this.db.prepare('INSERT OR IGNORE INTO meta (k, v) VALUES (?, ?)').run(`fix:${fix}`, record);
    });
  }

  proposals(project: string): Promise<ProposalRow[]> {
    return settle(() =>
      this.db
        .prepare(`SELECT ${PROPOSAL_COLUMNS} FROM proposals WHERE project = ? ORDER BY proposal`)
        .all(project)
        .map((row) => proposalOf(proven(ProposalSql, row, `a proposal of ${project}`))),
    );
  }

  proposal(project: string, proposal: string): Promise<{ row: ProposalRow; doc: WorkflowDocument } | undefined> {
    return settle(() => {
      const raw = this.db.prepare(`SELECT ${PROPOSAL_COLUMNS}, draft_doc FROM proposals WHERE project = ? AND proposal = ?`).get(project, proposal);
      if (raw === undefined) return undefined;
      const r = proven(ProposalDocSql, raw, `proposal ${proposal} of ${project}`);
      return { row: proposalOf(r), doc: json(WorkflowDocument, r.draft_doc, `the document of proposal ${proposal} of ${project}`) };
    });
  }

  writeProposal(w: ProposalWrite): Promise<ProposalOutcome> {
    return settle(() => this.writeProposalTx(w));
  }

  recordResult(w: ResultWrite): Promise<ResultOutcome> {
    return settle(() => this.writeResult(w));
  }

  results(project: string, harness: string, before: number | undefined, limit: number): Promise<KeptResult[]> {
    return settle(() =>
      this.db
        .prepare(`SELECT ${RESULT_COLUMNS} FROM results WHERE project = ? AND harness = ? AND id < ? ORDER BY id DESC LIMIT ?`)
        .all(project, harness, before ?? Number.MAX_SAFE_INTEGER, limit)
        .map((row) => resultOf(proven(ResultSql, row, `a result of ${project}`))),
    );
  }

  withdrawResult(w: WithdrawWrite): Promise<WithdrawOutcome> {
    return settle(() => this.writeWithdraw(w));
  }

  resultTotals(project: string, harness: string, by?: string): Promise<TaskTotals[]> {
    // `by` is a context key (contracts ContextKey: lower-case letters, digits, "_" and "-"), so it is safe inside a quoted JSON path
    if (by !== undefined && !/^[a-z][a-z0-9_-]*$/u.test(by)) return Promise.reject(new RegistryStoreError(`"${by}" is not a context key.`));
    const group = by === undefined ? 'NULL' : `json_extract(context, '$."${by}"')`;
    return settle(() =>
      this.db
        .prepare(
          `SELECT task, ${group} AS grp, COUNT(*) AS records, SUM(trials) AS trials, SUM(successes) AS successes,
                  SUM(CASE WHEN json_extract(ran, '$.form') = 'installed' THEN 1 ELSE 0 END) AS installed,
                  SUM(tokens) AS tokens, SUM(CASE WHEN tokens IS NULL THEN 0 ELSE trials END) AS token_trials,
                  SUM(usd) AS usd, SUM(CASE WHEN usd IS NULL THEN 0 ELSE trials END) AS usd_trials
             FROM results WHERE project = ? AND harness = ? AND withdrawn IS NULL GROUP BY task, grp ORDER BY task, grp IS NOT NULL, grp`,
        )
        .all(project, harness)
        .map((row) => {
          const r = proven(TotalsSql, row, `the results of ${project}`);
          const tokens = costOf(r.tokens, r.token_trials);
          const usd = costOf(r.usd, r.usd_trials);
          return { task: r.task, ...(r.grp === null ? {} : { group: r.grp }), installed: r.installed, records: r.records, trials: r.trials, successes: r.successes, ...(tokens === undefined ? {} : { tokens }), ...(usd === undefined ? {} : { usd }) };
        }),
    );
  }

  pin(project: string, version: number): Promise<string | undefined> {
    return settle(() => {
      const row = this.db.prepare("SELECT json_extract(compiled, '$.harness') AS harness FROM versions WHERE project = ? AND version = ?").get(project, version);
      if (row === undefined) return undefined;
      const h = proven(z.strictObject({ harness: z.string().regex(/^sha256:[0-9a-f]{64}$/).nullable() }), row, `the pin of v${String(version)} of ${project}`).harness;
      return h ?? undefined;
    });
  }

  write(change: Write): Promise<WriteOutcome> {
    return settle(() => this.writeAll(change));
  }

  check(): Promise<Probe> {
    try {
      proven(SchemaRow, this.db.prepare(`SELECT v FROM meta WHERE k = 'schema'`).get(), 'its schema version');
      return Promise.resolve({ name: 'database', ok: true });
    } catch (e) {
      return Promise.resolve({ name: 'database', ok: false, reason: `The Registry database ${this.path} does not answer: ${String(e)}` });
    }
  }

  close(): void {
    this.db.close();
  }
}

/** A step that may throw, as a promise: its value, or its failure as an `Error`. */
function settle<T>(f: () => T): Promise<T> {
  try {
    return Promise.resolve(f());
  } catch (e) {
    return Promise.reject(e instanceof Error ? e : new RegistryStoreError(`A value that is not an Error was thrown: ${String(e)}`));
  }
}
