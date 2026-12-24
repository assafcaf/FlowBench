/**
 * The Registry service (docs/registry-spec.md): projects, their one shared draft, and their
 * published versions, kept in the Registry's own store. Clients reach it only through the
 * `registry/1.1` contract (ADR-0003), here as one call, `handle(request)`, that the Gateway mounts.
 *
 * Every request is proven before anything reads it (R4): the envelope, then the body by the schema
 * of its type. A command needs an idempotency key, and changes a project only from the revision
 * its caller read (G12). Time and ids come from outside (`now`, `newId`), so tests decide them.
 */
import {
  CreateProject,
  DeleteProject,
  ImportProject,
  CloseProposal,
  OpenProposal,
  ProtectProject,
  PublishProposal,
  SaveProposal,
  PublishVersion,
  REASONS,
  RecordResult,
  RepublishVersion,
  WithdrawResult,
  REGISTRY_CONTRACT,
  MAIN_BRANCH,
  REGISTRY_LIMITS,
  REGISTRY_SERVICE,
  REGISTRY_STREAM,
  RegistryCommands,
  RegistryQueries,
  RenameProject,
  RequestEnvelope,
  ResetDraft,
  SaveDraft,
  StarterProject,
  checkRunPlan,
  fail,
  isRegistryCommand,
  isRegistryQuery,
  issuesText,
  ok,
  distinctParts,
  protectedAbsent,
  protectedPartWords,
  protectedTouched,
  readiness,
  refuse,
  successInterval,
  welcome,
  type CatalogEntry,
  type Hello,
  type HelloAnswer,
  type Probe,
  type Problem,
  type ProjectSummary,
  type ProtectedPart,
  type ProposalSummary,
  type Readiness,
  type RegistryAnswer,
  type RegistryCommandType,
  type RegistryEvent,
  type RegistryQueryType,
  type RecordedResult,
  type Result,
  type ResultTotals,
  type VersionSummary,
  type WorkflowDocument,
} from '@flowbench/contracts';
import type { z } from 'zod';
import { REQUEST_BOUNDS, canonicalOf, hashText, type Canonical } from './canonical.js';
import { compileProven, DefinitionsFault, type Definitions } from './definitions.js';
import { publishesFollowedByRename, publishRenames } from './names.js';
import { nameKey, unreadablePlan, type KeptResult, type ProjectRow, type ProposalOutcome, type ProposalRow, type ProposalWrite, type Reason, type RegistryStore, type ResultRow, type TaskTotals, type VersionHead, type VersionRow, type Write } from './store.js';

export interface RegistryOptions {
  store: RegistryStore;
  definitions: Definitions;
  /** The time now, as ISO 8601 in UTC with milliseconds (`new Date().toISOString()`). */
  now: () => string;
  /** A new unique id for an event. */
  newId: () => string;
  /** Every failure that is not the caller's: a store that does not answer, a compiler that broke its contract. Required, so none is lost. */
  onError: (error: Error) => void;
  /** The Registry's own version, for readiness (the package version). */
  version: string;
  /**
   * The one place a document's format changes (assumption N7): the document in the current format
   * and what changed, or undefined when it is current. Run on every draft save and by
   * `upgradeDrafts`; published versions are never upgraded. A Registry that knows no format
   * change passes `() => undefined`.
   */
  upgrade: Upgrade;
}

/** A format upgrade of a document (see `RegistryOptions.upgrade`). */
export type Upgrade = (doc: WorkflowDocument) => { doc: WorkflowDocument; what: string } | undefined;

type Failure = { ok: false; error: ReturnType<typeof fail>['error'] };
type Body<S extends z.ZodType> = z.infer<S>;

/** Something the Registry relies on did not hold (its own store's rows, a hash): loud and named (R6). */
/** G7: an idempotency key and its answer are kept this many days, as the engine's (P11); a client retries within minutes. */
export const KEY_DAYS = 7;
const KEY_MS = KEY_DAYS * 24 * 60 * 60 * 1000;

/** The oldest answer a command asked at `at` may still replay: `KEY_DAYS` before it. `at` comes from `now()`, which must be ISO 8601. */
export function keptSince(at: string): string {
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) throw new RegistryFault(`now() gave "${at}", which is not an ISO 8601 time.`);
  return new Date(ms - KEY_MS).toISOString();
}

export class RegistryFault extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RegistryFault';
  }
}

/** A command's context: who acted and the key it is kept under. */
interface Act {
  type: RegistryCommandType;
  key: string;
  requestHash: string;
  by: string;
  at: string;
}

const summaryOf = (p: ProjectRow): ProjectSummary => ({
  project: p.project,
  name: p.name,
  revision: p.revision,
  latest: p.latest,
  basedOn: p.basedOn,
  draftChanged: p.draftHash !== p.latestHash,
  branch: p.branch,
  ...(p.protected === undefined || p.protected.length === 0 ? {} : { protected: p.protected }),
  createdAt: p.createdAt,
  updatedAt: p.updatedAt,
});

const proposalSummary = (r: ProposalRow): ProposalSummary => ({ ...r });

const headOf = (v: VersionHead): VersionSummary => ({
  project: v.project,
  version: v.version,
  hash: v.hash,
  note: v.note,
  publishedAt: v.publishedAt,
  by: v.by,
  runnable: v.runnable,
  compiler: v.compiler,
  ...(v.rebuilt === undefined ? {} : { rebuilt: v.rebuilt }),
  ...(v.republish === undefined ? {} : { republish: v.republish }),
  ...(v.parent === undefined ? {} : { parent: v.parent }),
  branch: v.branch,
});

export class Registry {
  constructor(private readonly o: RegistryOptions) {}

  /** The hello every client sends first: the same major is accepted (ADR-0003). */
  hello(h: Hello): HelloAnswer {
    return welcome(h, REGISTRY_CONTRACT);
  }

  /** `/readyz`: ready when the store answers. */
  async ready(): Promise<Result<Readiness>> {
    let probe: Probe;
    try {
      probe = await this.o.store.check();
    } catch (e) {
      probe = { name: 'database', ok: false, reason: `The Registry database does not answer: ${errorOf(e).message}` };
    }
    return readiness(REGISTRY_SERVICE, this.o.version, [probe], [REGISTRY_CONTRACT]);
  }

  /**
   * One request, command or query. The answer is the contract's answer for its type
   * (`RegistryAnswers`), or a ServiceError that says what is wrong and how to fix it.
   */
  async handle(raw: unknown): Promise<Result<unknown>> {
    try {
      return await this.dispatch(raw);
    } catch (e) {
      const error = errorOf(e);
      this.o.onError(error);
      if (e instanceof DefinitionsFault) return fail('unavailable', `The compiler could not judge this workflow: ${error.message} Nothing was changed.`);
      return fail('unavailable', 'The Registry could not reach its database. Nothing was changed. Try again; if it keeps failing, the Registry is not ready (see /readyz).');
    }
  }

  private async dispatch(raw: unknown): Promise<Result<unknown>> {
    const env = RequestEnvelope.safeParse(raw);
    if (!env.success) return fail('invalid', `The request is not a FlowBench request: ${issuesText(env.error.issues)}.`);
    const r = env.data;
    if (r.v !== 1) return fail('incompatible', `"${r.type}" is version 1 in ${REGISTRY_CONTRACT}; this request is version ${String(r.v)}. Update the older one.`);
    if (isRegistryQuery(r.type)) return this.query(r.type, r.body);
    if (!isRegistryCommand(r.type)) return fail('invalid', `The Registry does not know the request "${r.type}". It knows ${[...Object.keys(RegistryCommands), ...Object.keys(RegistryQueries)].join(', ')}.`);
    switch (r.type) {
      case 'project.create':
        return this.command(r, r.type, CreateProject, (act, b) => this.create(act, b));
      case 'project.import':
        return this.command(r, r.type, ImportProject, (act, b) => this.import(act, b));
      case 'project.starter':
        return this.command(r, r.type, StarterProject, (act, b) => this.starter(act, b));
      case 'draft.save':
        return this.command(r, r.type, SaveDraft, (act, b) => this.saveDraft(act, b));
      case 'version.publish':
        return this.command(r, r.type, PublishVersion, (act, b) => this.publish(act, b));
      case 'version.republish':
        return this.command(r, r.type, RepublishVersion, (act, b) => this.republish(act, b));
      case 'draft.reset':
        return this.command(r, r.type, ResetDraft, (act, b) => this.reset(act, b));
      case 'project.rename':
        return this.command(r, r.type, RenameProject, (act, b) => this.rename(act, b));
      case 'project.protect':
        return this.command(r, r.type, ProtectProject, (act, b) => this.protect(act, b));
      case 'proposal.open':
        return this.command(r, r.type, OpenProposal, (act, b) => this.openProposal(act, b));
      case 'proposal.save':
        return this.command(r, r.type, SaveProposal, (act, b) => this.saveProposal(act, b));
      case 'proposal.publish':
        return this.command(r, r.type, PublishProposal, (act, b) => this.publishProposal(act, b));
      case 'proposal.close':
        return this.command(r, r.type, CloseProposal, (act, b) => this.closeProposal(act, b));
      case 'project.delete':
        return this.command(r, r.type, DeleteProject, (act, b) => this.remove(act, b));
      case 'result.record':
        return this.command(r, r.type, RecordResult, (act, b) => this.recordResult(act, b));
      case 'result.withdraw':
        return this.command(r, r.type, WithdrawResult, (act, b) => this.withdrawResult(act, b));
    }
  }

  /**
   * Prove a command, then do it once: the body by its schema, the key present, and a key used
   * before answered from what it answered then (G7).
   */
  private async command<S extends z.ZodType>(r: RequestEnvelope, type: RegistryCommandType, schema: S, then: (act: Act, body: z.infer<S>) => Promise<Result<unknown>>): Promise<Result<unknown>> {
    const body = schema.safeParse(r.body);
    if (!body.success) return fail('invalid', `${type}: ${issuesText(body.error.issues)}.`);
    if (r.idempotencyKey === undefined) return fail('invalid', `${type} changes state, so it needs an idempotencyKey: the same key twice does it once.`);
    // Every document a command carries is in its body, so this proves them all (G1, G10) before any work.
    const request = canonicalOf(body.data, '', REQUEST_BOUNDS);
    if (!request.ok) return fail('invalid', `${type}: ${request.where} ${request.problem}.`);
    const act: Act = { type, key: r.idempotencyKey, requestHash: hashText(`${type}\n${request.value.hash}`), by: r.by.person ?? r.by.client, at: this.o.now() };
    const kept = await this.o.store.recall(act.key, keptSince(act.at));
    if (kept !== undefined) return this.replayed(act, kept.requestHash, kept.answer);
    return then(act, body.data);
  }

  /* ─────────── commands ─────────── */

  private async create(act: Act, b: Body<typeof CreateProject>): Promise<Result<unknown>> {
    const checked = docOf(act.type, b.doc, 'doc');
    if (!checked.ok) return checked;
    const doc = checked.value;
    // The id is the system's (ADR-0052): made here unless an older client still names one.
    const id = b.project ?? this.o.newId().toLowerCase();
    if ((await this.o.store.project(id)) !== undefined) return taken(id);
    const version = await this.versionRow(id, 1, b.doc, doc, b.note, act.by, act.at, { branch: MAIN_BRANCH });
    const project: ProjectRow = { project: id, name: b.name, revision: 1, latest: 1, latestHash: doc.hash, basedOn: 1, branch: MAIN_BRANCH, draftHash: doc.hash, savedAt: act.at, createdAt: act.at, updatedAt: act.at, deletedAt: null };
    const answer = summaryOf(project);
    return this.write(act, answer, {
      expected: 'new',
      project,
      uniqueName: true,
      draft: { doc: b.doc, text: doc.text },
      versions: [{ row: version, text: doc.text }],
      event: { ...this.eventBase(act), type: 'ProjectCreated', body: { project: id, revision: 1, name: b.name, version: 1, hash: doc.hash } },
    });
  }

  /** G18: the first project, made once by the Registry itself; every caller gets the same one. */
  private async starter(act: Act, b: Body<typeof StarterProject>): Promise<Result<unknown>> {
    const first = async (): Promise<Result<unknown>> => {
      const [p] = await this.o.store.projects(undefined, 1);
      if (p === undefined) throw new RegistryFault('project.starter found a live project, then none: the store broke its own answer.');
      return ok({ made: false, project: summaryOf(p) });
    };
    if ((await this.o.store.projects(undefined, 1)).length) return first();
    const checked = docOf(act.type, b.doc, 'doc');
    if (!checked.ok) return checked;
    const doc = checked.value;
    // p1: the id the old app gave the first project; a new one if p1 was used and retired (G8).
    const id = (await this.o.store.project('p1')) === undefined ? 'p1' : this.o.newId().toLowerCase();
    const version = await this.versionRow(id, 1, b.doc, doc, b.note, act.by, act.at, { branch: MAIN_BRANCH });
    const project: ProjectRow = { project: id, name: b.name, revision: 1, latest: 1, latestHash: doc.hash, basedOn: 1, branch: MAIN_BRANCH, draftHash: doc.hash, savedAt: act.at, createdAt: act.at, updatedAt: act.at, deletedAt: null };
    const answer: RegistryAnswer<'project.starter'> = { made: true, project: summaryOf(project) };
    const out = await this.write(act, answer, {
      expected: 'first',
      project,
      draft: { doc: b.doc, text: doc.text },
      versions: [{ row: version, text: doc.text }],
      event: { ...this.eventBase(act), type: 'ProjectCreated', body: { project: id, revision: 1, name: b.name, version: 1, hash: doc.hash } },
    });
    return out === NOT_FIRST ? first() : out;
  }

  private async import(act: Act, b: Body<typeof ImportProject>): Promise<Result<unknown>> {
    for (const [i, v] of b.versions.entries()) {
      const before = b.versions[i - 1];
      if (before !== undefined && v.version <= before.version) return fail('invalid', `project.import: versions must rise strictly; v${String(v.version)} comes after v${String(before.version)}.`);
    }
    const checkedDraft = docOf(act.type, b.draft, 'draft');
    if (!checkedDraft.ok) return checkedDraft;
    const draft = checkedDraft.value;
    if ((await this.o.store.project(b.project)) !== undefined) return taken(b.project);
    const versions: Array<{ row: VersionRow; text: string }> = [];
    for (const v of b.versions) {
      const checked = docOf(act.type, v.doc, `v${String(v.version)} doc`);
      if (!checked.ok) return checked;
      const doc = checked.value;
      // ADR-0065: an import keeps numbers, not lineage: no parent, on main
      versions.push({ row: await this.versionRow(b.project, v.version, v.doc, doc, v.note, act.by, v.at, { branch: MAIN_BRANCH }), text: doc.text });
    }
    const newest = versions.at(-1);
    if (newest === undefined) throw new RegistryFault('project.import came with no versions, which its schema refuses.');
    const project: ProjectRow = {
      project: b.project,
      name: b.name,
      revision: 1,
      latest: newest.row.version,
      latestHash: newest.row.hash,
      basedOn: newest.row.version,
      branch: MAIN_BRANCH,
      draftHash: draft.hash,
      savedAt: act.at,
      createdAt: act.at,
      updatedAt: act.at,
      deletedAt: null,
    };
    return this.write(act, summaryOf(project), {
      expected: 'new',
      project,
      uniqueName: true,
      draft: { doc: b.draft, text: draft.text },
      versions,
      event: { ...this.eventBase(act), type: 'ProjectImported', body: { project: b.project, revision: 1, name: b.name, versions: versions.length, latest: newest.row.version, hash: newest.row.hash } },
    });
  }

  private async saveDraft(act: Act, b: Body<typeof SaveDraft>): Promise<Result<unknown>> {
    const checked = docOf(act.type, b.doc, 'doc');
    if (!checked.ok) return checked;
    const p = await this.live(b.project, b.expectedRevision);
    if (!p.ok) return p;
    // N7: the save is where a draft takes the current format, as part of the person's own write.
    const kept = await this.inFormat(p.value, b.doc, checked.value);
    const doc = kept.c;
    // A save that changes nothing writes nothing (G14): autosave never adds an empty change.
    if (doc.hash === p.value.draftHash) return ok(summaryOf(p.value));
    if (b.keep === 'protected') {
      const keeps = await this.keepsProtected(p.value, kept.doc);
      if (!keeps.ok) return keeps;
    }
    const project: ProjectRow = { ...p.value, revision: p.value.revision + 1, draftHash: doc.hash, savedAt: act.at, updatedAt: act.at };
    return this.write(act, summaryOf(project), {
      expected: p.value.revision,
      project,
      draft: { doc: kept.doc, text: doc.text },
      versions: [],
      event: { ...this.eventBase(act), type: 'DraftSaved', body: { project: b.project, revision: project.revision, hash: doc.hash } },
    });
  }

  private async publish(act: Act, b: Body<typeof PublishVersion>): Promise<Result<unknown>> {
    const p = await this.live(b.project, b.expectedRevision);
    if (!p.ok) return p;
    const was = p.value;
    if (was.draftHash === was.latestHash) return fail('refused', `v${String(was.latest)} of ${was.project} already holds this draft. Change something in the draft first.`);
    // ADR-0065: nor the version it started from (a saved draft equal to it in the current format is kept as that version, N7)
    if (was.draftHash === (await this.baseHash(was))) return fail('refused', `The draft of ${was.project} holds v${String(was.basedOn)}, the version it started from. Change something in the draft first.`);
    // ADR-0065: and the newest, compared in the current format, when the draft started elsewhere
    if (was.basedOn !== was.latest && (await this.sameInFormat(was.project, was.latest, was.draftHash)))
      return fail('refused', `v${String(was.latest)} of ${was.project} already holds this draft. Change something in the draft first.`);
    const n = was.latest + 1;
    if (n > REGISTRY_LIMITS.versions) return fail('refused', `${was.project} holds ${String(REGISTRY_LIMITS.versions)} versions, the most a project may hold. Make a new project from this draft.`);
    const draft = await this.o.store.draft(was.project);
    if (draft === undefined) return fail('not_found', `The draft of ${was.project} is not in the Registry.`);
    const doc = proven(draft);
    if (doc.hash !== was.draftHash) throw new RegistryFault(`The draft of ${was.project} hashes to ${doc.hash}, but its project row says ${was.draftHash}.`);
    const version = await this.versionRow(was.project, n, draft, doc, b.note, act.by, act.at, { parent: was.basedOn, branch: was.branch });
    const project: ProjectRow = { ...was, revision: was.revision + 1, latest: n, latestHash: doc.hash, basedOn: n, updatedAt: act.at };
    return this.write(act, headOf(version), {
      expected: was.revision,
      project,
      versions: [{ row: version, text: doc.text }],
      event: { ...this.eventBase(act), type: 'VersionPublished', body: { project: was.project, revision: project.revision, version: n, hash: doc.hash, runnable: version.runnable, parent: was.basedOn, branch: was.branch } },
    });
  }

  /**
   * P7-2 (ADR-0058): version `b.version` again as the next version, its document as it is, built by
   * the compiler the Registry has now. Only for a version marked `plan-unreadable` (its kept plan is
   * in a format this FlowBench cannot read, and its document compiled when it was judged); any other
   * version is refused, naming why. The draft is not touched; the old version stays as it is kept.
   */
  private async republish(act: Act, b: Body<typeof RepublishVersion>): Promise<Result<unknown>> {
    const p = await this.live(b.project, b.expectedRevision);
    if (!p.ok) return p;
    const was = p.value;
    const v = await this.o.store.version(b.project, b.version);
    if (v === undefined) return noVersion(b.project, b.version, was.latest);
    const name = `v${String(v.version)} of ${was.project}`;
    if (v.compiled.runnable) return fail('refused', `${name} runs as it is kept, so there is nothing to publish again.`);
    const first = problemText(v.compiled.problems[0]);
    if (v.compiled.republish !== 'plan-unreadable') return fail('refused', `${name} does not compile, so publishing it again would not make it run. The first problem: ${first} Open it as a draft, fix it and publish.`, { ...(v.compiled.republish === undefined ? {} : { republish: v.compiled.republish }), problems: v.compiled.problems });
    const n = was.latest + 1;
    if (n > REGISTRY_LIMITS.versions) return fail('refused', `${was.project} holds ${String(REGISTRY_LIMITS.versions)} versions, the most a project may hold. Make a new project from this draft.`);
    const doc = proven(v.doc);
    const note = `v${String(v.version)} published again, unchanged: its run plan was in a format this FlowBench cannot read, so ${this.o.definitions.compiler} built it again.`;
    const version = await this.versionRow(was.project, n, v.doc, doc, note.slice(0, REGISTRY_LIMITS.noteChars), act.by, act.at, { parent: v.version, branch: v.branch });
    if (!version.compiled.runnable) return fail('refused', `${name} does not compile with the compiler FlowBench has now. The first problem: ${problemText(version.compiled.problems[0])} Open it as a draft, fix it and publish.`, { republish: 'does-not-compile', problems: version.compiled.problems });
    // a draft that holds this very document now holds the new version
    const project: ProjectRow = { ...was, revision: was.revision + 1, latest: n, latestHash: doc.hash, ...(was.draftHash === doc.hash ? { basedOn: n, branch: v.branch } : {}), updatedAt: act.at };
    return this.write(act, headOf(version), {
      expected: was.revision,
      project,
      versions: [{ row: version, text: doc.text }],
      event: { ...this.eventBase(act), type: 'VersionPublished', body: { project: was.project, revision: project.revision, version: n, hash: doc.hash, runnable: true, republishOf: v.version, parent: v.version, branch: v.branch } },
    });
  }

  private async reset(act: Act, b: Body<typeof ResetDraft>): Promise<Result<unknown>> {
    const p = await this.live(b.project, b.expectedRevision);
    if (!p.ok) return p;
    const v = await this.o.store.version(b.project, b.version);
    if (v === undefined) return noVersion(b.project, b.version, p.value.latest);
    const branch = b.branch ?? v.branch;
    if (b.branch !== undefined) {
      // ADR-0065: read at the revision the write names, so no other write can move a branch in between
      const branches = await this.o.store.branches(b.project);
      const held = branches.find((x) => x.branch === b.branch);
      if (held !== undefined && held.head !== v.version)
        return fail('refused', `${b.branch} is at v${String(held.head)}, so it cannot start again from v${String(v.version)}. Name a new branch, or start from v${String(held.head)}.`);
      if (held === undefined && branches.length >= REGISTRY_LIMITS.branches)
        return fail('refused', `${b.project} holds ${String(REGISTRY_LIMITS.branches)} branches, the most a project may hold, and branches are never deleted. Continue one of them, or make a new project from this draft.`);
    }
    const doc = proven(v.doc);
    const project: ProjectRow = { ...p.value, revision: p.value.revision + 1, basedOn: v.version, branch, draftHash: v.hash, savedAt: act.at, updatedAt: act.at };
    return this.write(act, summaryOf(project), {
      expected: p.value.revision,
      project,
      draft: { doc: v.doc, text: doc.text },
      versions: [],
      event: { ...this.eventBase(act), type: 'DraftReset', body: { project: b.project, revision: project.revision, version: v.version, hash: v.hash, branch } },
    });
  }

  private async rename(act: Act, b: Body<typeof RenameProject>): Promise<Result<unknown>> {
    const p = await this.live(b.project, b.expectedRevision);
    if (!p.ok) return p;
    const project: ProjectRow = { ...p.value, name: b.name, revision: p.value.revision + 1, updatedAt: act.at };
    return this.write(act, summaryOf(project), { expected: p.value.revision, project, uniqueName: true, versions: [], event: { ...this.eventBase(act), type: 'ProjectRenamed', body: { project: b.project, revision: project.revision, name: b.name } } });
  }

  /**
   * ADR-0066: a save that must keep the project's protected parts, checked against the draft as it
   * stands at the revision the save names. Both are compared in the current format (N7), so a draft
   * kept in an older format does not read as changed.
   */
  private async keepsProtected(p: ProjectRow, next: WorkflowDocument): Promise<Result<undefined>> {
    const parts = p.protected ?? [];
    if (parts.length === 0) return ok(undefined);
    const now = await this.draftInFormat(p.project);
    // N7: `next` may be the base version as it is kept, in an older format
    const changed = protectedTouched(parts, now, this.o.upgrade(next)?.doc ?? next);
    if (changed.length === 0) return ok(undefined);
    return protectedRefusal(p.project, changed);
  }

  /** The project's draft in the current format. */
  private async draftInFormat(project: string): Promise<WorkflowDocument> {
    const draft = await this.o.store.draft(project);
    if (draft === undefined) throw new RegistryFault(`Project ${project} has no draft in the store.`);
    return this.o.upgrade(draft)?.doc ?? draft;
  }

  /* ─────────── proposals (ADR-0067) ─────────── */

  /**
   * Where a proposal may start, and the branch it publishes onto: a new name, or an existing one at
   * its head; no name means the version's own branch, only at its head. Read at `revision`, as
   * `draft.reset` does; checked again at publish.
   */
  private async lineFor(project: string, version: VersionRow, named: string | undefined): Promise<Result<string>> {
    const branch = named ?? version.branch;
    const branches = await this.o.store.branches(project);
    const held = branches.find((x) => x.branch === branch);
    if (held !== undefined && held.head !== version.version)
      return fail('refused', named === undefined
        ? `v${String(version.version)} is not the newest version of ${branch} (v${String(held.head)} is), so a proposal from it cannot be published there. Name a new branch for it, or propose from v${String(held.head)}.`
        : `${branch} is at v${String(held.head)}, so a proposal on it must start from v${String(held.head)}. Name a new branch, or start from v${String(held.head)}.`);
    if (held === undefined && branches.length >= REGISTRY_LIMITS.branches)
      return fail('refused', `${project} holds ${String(REGISTRY_LIMITS.branches)} branches, the most a project may hold, and branches are never deleted. Propose on one of them.`);
    return ok(branch);
  }

  private async openProposal(act: Act, b: Body<typeof OpenProposal>): Promise<Result<unknown>> {
    const p = await this.live(b.project);
    if (!p.ok) return p;
    const v = await this.o.store.version(b.project, b.version);
    if (v === undefined) return noVersion(b.project, b.version, p.value.latest);
    const line = await this.lineFor(b.project, v, b.branch);
    if (!line.ok) return line;
    const row: ProposalRow = { project: b.project, proposal: b.proposal, revision: 1, basedOn: v.version, branch: line.value, hash: v.hash, by: act.by, ...(b.via === undefined ? {} : { via: b.via }), openedAt: act.at, savedAt: act.at };
    return this.proposalWrite(act, proposalSummary(row), {
      project: b.project,
      proposal: b.proposal,
      expected: 'new',
      row,
      text: JSON.stringify(v.doc),
      event: (revision) => ({ ...this.eventBase(act), type: 'ProposalOpened', body: { project: b.project, revision, proposal: b.proposal, proposalRevision: 1, version: v.version, branch: line.value, ...(b.via === undefined ? {} : { via: b.via }) } }),
    });
  }

  /** An open proposal of a live project at `expected`, or why not. */
  private async openOne(project: string, proposal: string, expected: number): Promise<Result<{ project: ProjectRow; row: ProposalRow; doc: WorkflowDocument }>> {
    const p = await this.live(project);
    if (!p.ok) return p;
    const got = await this.o.store.proposal(project, proposal);
    if (got === undefined) return fail('not_found', `${project} has no open proposal ${proposal}: it was published or closed, or never opened.`);
    if (got.row.revision !== expected) return proposalStale(project, proposal, expected, got.row.revision);
    return ok({ project: p.value, ...got });
  }

  private async saveProposal(act: Act, b: Body<typeof SaveProposal>): Promise<Result<unknown>> {
    const checked = docOf(act.type, b.doc, 'doc');
    if (!checked.ok) return checked;
    const o = await this.openOne(b.project, b.proposal, b.expectedRevision);
    if (!o.ok) return o;
    const { project: p, row } = o.value;
    // ADR-0067 item 5: an agent never writes into a person's proposal
    if (b.via === 'grant' && row.via !== 'grant') return refuse(REASONS.grantScope, 'refused', `Proposal ${b.proposal} was opened by a person, so an agent cannot save it. Open a proposal of your own.`);
    const kept = await this.inFormat({ project: p.project, basedOn: row.basedOn }, b.doc, checked.value);
    if (kept.c.hash === row.hash) return ok(proposalSummary(row));
    const parts = p.protected ?? [];
    if (b.keep === 'protected' && parts.length > 0) {
      const now = o.value.doc;
      const changed = protectedTouched(parts, this.o.upgrade(now)?.doc ?? now, this.o.upgrade(kept.doc)?.doc ?? kept.doc);
      if (changed.length > 0) return protectedRefusal(p.project, changed);
    }
    const next: ProposalRow = { ...row, revision: row.revision + 1, hash: kept.c.hash, savedAt: act.at };
    return this.proposalWrite(act, proposalSummary(next), {
      project: b.project,
      proposal: b.proposal,
      expected: b.expectedRevision,
      row: next,
      text: kept.c.text,
      ...(b.keep === 'protected' ? { protectedSeen: parts } : {}),
      event: (revision) => ({ ...this.eventBase(act), type: 'ProposalSaved', body: { project: b.project, revision, proposal: b.proposal, proposalRevision: next.revision, hash: next.hash } }),
    });
  }

  private async closeProposal(act: Act, b: Body<typeof CloseProposal>): Promise<Result<unknown>> {
    const o = await this.openOne(b.project, b.proposal, b.expectedRevision);
    if (!o.ok) return o;
    return this.proposalWrite(act, { project: b.project, proposal: b.proposal }, {
      project: b.project,
      proposal: b.proposal,
      expected: b.expectedRevision,
      row: null,
      event: (revision) => ({ ...this.eventBase(act), type: 'ProposalClosed', body: { project: b.project, revision, proposal: b.proposal, proposalRevision: b.expectedRevision + 1 } }),
    });
  }

  private async publishProposal(act: Act, b: Body<typeof PublishProposal>): Promise<Result<unknown>> {
    const o = await this.openOne(b.project, b.proposal, b.expectedRevision);
    if (!o.ok) return o;
    const { row, doc: draft } = o.value;
    const p = await this.live(b.project, b.projectRevision);
    if (!p.ok) return p;
    const was = p.value;
    const parent = await this.o.store.version(was.project, row.basedOn);
    if (parent?.hash === row.hash || (await this.sameInFormat(was.project, row.basedOn, row.hash))) return fail('refused', `Proposal ${row.proposal} holds v${String(row.basedOn)}, the version it started from. Change something in it first.`);
    // ADR-0067: the branch's head must still be where the proposal started, so a branch never forks under its name
    const branches = await this.o.store.branches(was.project);
    const held = branches.find((x) => x.branch === row.branch);
    if (held !== undefined && held.head !== row.basedOn)
      return fail('refused', `${row.branch} moved on to v${String(held.head)} since proposal ${row.proposal} started from v${String(row.basedOn)}, so it cannot be published there. Open a new proposal from v${String(held.head)} and make the change again, or publish it on a new branch.`);
    if (held === undefined && branches.length >= REGISTRY_LIMITS.branches)
      return fail('refused', `${was.project} holds ${String(REGISTRY_LIMITS.branches)} branches, the most a project may hold, and branches are never deleted, so ${row.branch} cannot start. Close this proposal and propose on an existing branch.`);
    const n = was.latest + 1;
    if (n > REGISTRY_LIMITS.versions) return fail('refused', `${was.project} holds ${String(REGISTRY_LIMITS.versions)} versions, the most a project may hold. Make a new project from this proposal.`);
    const doc = proven(draft);
    if (doc.hash !== row.hash) throw new RegistryFault(`Proposal ${row.proposal} of ${was.project} hashes to ${doc.hash}, but its row says ${row.hash}.`);
    const version = await this.versionRow(was.project, n, draft, doc, b.note, act.by, act.at, { parent: row.basedOn, branch: row.branch });
    const project: ProjectRow = { ...was, revision: was.revision + 1, latest: n, latestHash: doc.hash, updatedAt: act.at };
    return this.write(act, headOf(version), {
      expected: was.revision,
      project,
      versions: [{ row: version, text: doc.text }],
      closeProposal: { proposal: row.proposal, expected: row.revision },
      event: { ...this.eventBase(act), type: 'VersionPublished', body: { project: was.project, revision: project.revision, version: n, hash: doc.hash, runnable: version.runnable, parent: row.basedOn, branch: row.branch, proposal: row.proposal } },
    });
  }

  private async proposalWrite(act: Act, answer: unknown, change: Omit<ProposalWrite, 'key' | 'requestHash' | 'answer' | 'at' | 'since'>): Promise<Result<unknown>> {
    const out: ProposalOutcome = await this.o.store.writeProposal({ ...change, key: act.key, requestHash: act.requestHash, answer, at: act.at, since: keptSince(act.at) });
    switch (out.kind) {
      case 'written':
        return ok(answer);
      case 'replay':
        return this.replayed(act, out.recalled.requestHash, out.recalled.answer);
      case 'gone':
        return fail('not_found', `There is no live project ${change.project} in the Registry.`);
      case 'stale':
        return out.revision === undefined
          ? fail('not_found', `${change.project} has no open proposal ${change.proposal}: it was published or closed meanwhile.`)
          : proposalStale(change.project, change.proposal, typeof change.expected === 'number' ? change.expected : 0, out.revision);
      case 'taken':
        return fail('refused', `${change.project} already has an open proposal ${change.proposal}. Pick another name, or work in that one.`);
      case 'full':
        return out.bound === 'proposals'
          ? fail('refused', `${change.project} holds ${String(REGISTRY_LIMITS.proposals)} open proposals, the most a project may hold. Publish or close one first.`)
          : fail('refused', `${change.project} holds ${String(REGISTRY_LIMITS.grantProposals)} proposals opened by agents, the most it may hold. A person publishes or closes one first.`);
      case 'protectedMoved':
        return fail('conflict', `The protected parts of ${change.project} changed while this save was checked, so nothing was saved. Read them again (describe), then save again.`);
    }
  }

  /** ADR-0066: a person sets the whole list of parts an agent's save may not change. */
  private async protect(act: Act, b: Body<typeof ProtectProject>): Promise<Result<unknown>> {
    const p = await this.live(b.project, b.expectedRevision);
    if (!p.ok) return p;
    const parts = distinctParts(b.parts);
    const project: ProjectRow = { ...p.value, protected: parts, revision: p.value.revision + 1, updatedAt: act.at };
    const answer: RegistryAnswer<'project.protect'> = { project: summaryOf(project), absent: protectedAbsent(parts, await this.draftInFormat(b.project)) };
    return this.write(act, answer, { expected: p.value.revision, project, versions: [], event: { ...this.eventBase(act), type: 'ProjectProtected', body: { project: b.project, revision: project.revision, parts } } });
  }

  private async remove(act: Act, b: Body<typeof DeleteProject>): Promise<Result<unknown>> {
    const p = await this.live(b.project, b.expectedRevision);
    if (!p.ok) return p;
    const project: ProjectRow = { ...p.value, revision: p.value.revision + 1, updatedAt: act.at, deletedAt: act.at };
    const answer: RegistryAnswer<'project.delete'> = { project: b.project, revision: project.revision };
    return this.write(act, answer, { expected: p.value.revision, project, versions: [], event: { ...this.eventBase(act), type: 'ProjectDeleted', body: { project: b.project, revision: project.revision } } });
  }

  /**
   * The draft `doc` as the Registry keeps it (N7): in the current format, and, when that equals
   * the version the draft started from in the current format (ADR-0065: its parent, not the newest,
   * which may be on another branch), that version itself, so a draft that differs from it only in
   * format is no change.
   */
  private async inFormat(p: Pick<ProjectRow, 'project' | 'basedOn'>, doc: WorkflowDocument, c: Canonical): Promise<{ doc: WorkflowDocument; c: Canonical; asVersion: boolean }> {
    const up = this.o.upgrade(doc);
    const draft = up ? { doc: up.doc, c: proven(up.doc) } : { doc, c };
    const base = await this.baseRow(p);
    if (draft.c.hash === base.hash) return { ...draft, asVersion: true };
    const current = this.o.upgrade(base.doc);
    if (current !== undefined && proven(current.doc).hash === draft.c.hash) return { doc: base.doc, c: proven(base.doc), asVersion: true };
    return { ...draft, asVersion: false };
  }

  /** Whether version `n`, in the current format, hashes to `hash`. */
  private async sameInFormat(project: string, n: number, hash: string): Promise<boolean> {
    const v = await this.o.store.version(project, n);
    if (v === undefined) return false;
    const up = this.o.upgrade(v.doc);
    return (up ? proven(up.doc).hash : v.hash) === hash;
  }

  /** The version the draft started from (ADR-0065). */
  private async baseRow(p: Pick<ProjectRow, 'project' | 'basedOn'>): Promise<VersionRow> {
    const base = await this.o.store.version(p.project, p.basedOn);
    if (base === undefined) throw new RegistryFault(`Project ${p.project} names v${String(p.basedOn)} as the version its draft started from, which the store does not hold.`);
    return base;
  }

  /** The hash of the version the draft started from. */
  private async baseHash(p: ProjectRow): Promise<string> {
    return p.basedOn === p.latest ? p.latestHash : (await this.baseRow(p)).hash;
  }

  /**
   * Gives back the names the old publish overwrote (names.ts), once per store: a project whose
   * newest name is a publish-rename gets the name it had before, as a `ProjectRenamed` whose
   * `causation` is the rename it undoes. A name another live project uses now is kept as it is
   * (duplicates are the person's to settle, G17), and so is a project that changed meanwhile.
   * Says what it did, and records it in the store, so the next start does nothing.
   */
  async restoreNames(): Promise<NameRestore[]> {
    const s = this.o.store;
    if ((await s.fixDone(RESTORE_NAMES)) !== undefined) return [];
    const events = await allEvents(s);
    const harness = new Map<string, string>();
    for (const { project, version } of publishesFollowedByRename(events)) {
      const v = await s.version(project, version);
      if (v !== undefined) harness.set(`${project}@${String(version)}`, v.doc.harness.name);
    }
    const out: NameRestore[] = [];
    for (const r of publishRenames(events, (p, v) => harness.get(`${p}@${String(v)}`))) {
      const p = await s.project(r.project);
      if (p === undefined || p.deletedAt !== null || p.name !== r.current) {
        out.push({ project: r.project, from: r.current, to: r.earlier, outcome: 'changed' });
        continue;
      }
      const at = this.o.now();
      const project: ProjectRow = { ...p, name: r.earlier, revision: p.revision + 1, updatedAt: at };
      const key = `${RESTORE_NAMES}:${r.project}:${String(p.revision)}`;
      const w = await s.write({
        key,
        requestHash: hashText(key),
        answer: summaryOf(project),
        at,
        since: keptSince(at),
        expected: p.revision,
        project,
        uniqueName: true,
        versions: [],
        event: { id: this.o.newId(), v: 1, at, stream: REGISTRY_STREAM, causation: r.event, type: 'ProjectRenamed', body: { project: r.project, revision: project.revision, name: r.earlier } },
      });
      out.push({ project: r.project, from: r.current, to: r.earlier, outcome: w.kind === 'written' ? 'restored' : w.kind === 'nameTaken' ? 'inUse' : 'changed' });
    }
    await s.markFixDone(RESTORE_NAMES, JSON.stringify({ at: this.o.now(), names: out }));
    return out;
  }

  /**
   * Brings the drafts in this store to the current format (`RegistryOptions.upgrade`), once per
   * store (`fix` names the upgrade; QA P13-4, N7). Drafts saved from now on take it as they are
   * saved; this catches the ones saved before. Opening a document never writes.
   * - A project with no draft change (its draft is the version it started from) is left as it is: rewriting
   *   it would show a change the person never made, and published versions are frozen.
   * - A draft that differs from the version it started from only in format is reset to that version
   *   (`DraftReset`), so a stray draft an earlier editor wrote on open reads as no change.
   * - Any other draft is saved upgraded (`DraftSaved`).
   * Each change is one write keyed by the fix, the project and its revision; a project that changed
   * meanwhile is left (`changed`). Says what it did and records it in the store.
   */
  async upgradeDrafts(fix: string): Promise<DraftUpgrade[]> {
    const s = this.o.store;
    if ((await s.fixDone(fix)) !== undefined) return [];
    const out: DraftUpgrade[] = [];
    for (const p of await allProjects(s)) {
      if (p.draftHash === (await this.baseHash(p))) continue;
      const draft = await s.draft(p.project);
      if (draft === undefined) throw new RegistryFault(`Project ${p.project} has a draft change but the store holds no draft.`);
      const kept = await this.inFormat(p, draft, proven(draft));
      if (kept.c.hash === p.draftHash) continue;
      const at = this.o.now();
      const key = `${fix}:${p.project}:${String(p.revision)}`;
      const project: ProjectRow = { ...p, revision: p.revision + 1, draftHash: kept.c.hash, savedAt: at, updatedAt: at };
      const head = { id: this.o.newId(), v: 1, at, stream: REGISTRY_STREAM } as const;
      const event: Write['event'] = kept.asVersion
        ? { ...head, type: 'DraftReset', body: { project: p.project, revision: project.revision, version: p.basedOn, hash: kept.c.hash, branch: p.branch } }
        : { ...head, type: 'DraftSaved', body: { project: p.project, revision: project.revision, hash: kept.c.hash } };
      const w = await s.write({ key, requestHash: hashText(key), answer: summaryOf(project), at, since: keptSince(at), expected: p.revision, project, draft: { doc: kept.doc, text: kept.c.text }, versions: [], event });
      out.push({ project: p.project, outcome: w.kind === 'written' ? (kept.asVersion ? 'reset' : 'upgraded') : 'changed', what: this.o.upgrade(draft)?.what ?? 'already in the current format' });
    }
    await s.markFixDone(fix, JSON.stringify({ at: this.o.now(), drafts: out }));
    return out;
  }

  /**
   * ADR-0058's one-time upgrade, once per store (`RECORD_BUILDS`): every version published before
   * builds were kept is compiled once by today's compiler. One that compiles gets its build kept
   * under its new pin and a `rebuilt` record (which compiler, when, the pin it had); from then on it
   * is never compiled again. One that no longer compiles is marked `republish: 'does-not-compile'`.
   * Versions that never compiled are left as they are. A failure (the compiler not answering) stops
   * it unrecorded, so the next start goes on from the versions not done yet.
   */
  async recordBuilds(): Promise<BuildRecord[]> {
    const s = this.o.store;
    if ((await s.fixDone(RECORD_BUILDS)) !== undefined) return [];
    const out: BuildRecord[] = [];
    for (const p of await allProjects(s)) {
      for (const head of await allVersions(s, p.project)) {
        const v = await s.version(p.project, head.version);
        if (v === undefined || !v.compiled.runnable || v.compiled.rebuilt !== undefined) continue;
        if ((await s.build(v.compiled.harness)) !== undefined) continue;
        const previous = v.compiled.harness;
        const rebuilt = { compiler: this.o.definitions.compiler, at: this.o.now(), previous };
        const now = await compileProven(this.o.definitions, v.doc);
        if (now.compiled.runnable) {
          if (now.build === undefined) throw new DefinitionsFault(`The compiler ${this.o.definitions.compiler} compiled v${String(v.version)} of ${v.project} but gave no build.`);
          await s.rebuild({ project: v.project, version: v.version, compiler: this.o.definitions.compiler, compiled: { ...now.compiled, rebuilt }, build: now.build });
          out.push({ project: v.project, version: v.version, outcome: 'recorded', previous, harness: now.compiled.harness });
        } else {
          await s.rebuild({ project: v.project, version: v.version, compiler: this.o.definitions.compiler, compiled: { ...now.compiled, republish: 'does-not-compile', rebuilt } });
          const [first] = now.compiled.problems;
          out.push({ project: v.project, version: v.version, outcome: 'republish', previous, problem: problemText(first), ...(first.rule === undefined ? {} : { rule: first.rule }) });
        }
      }
    }
    await s.markFixDone(RECORD_BUILDS, JSON.stringify({ at: this.o.now(), versions: out }));
    return out;
  }

  /**
   * P7-2, at every start: each version kept as runnable whose plan is in a format this FlowBench
   * cannot read is judged once, by compiling its document with today's compiler. One that compiles
   * is marked `plan-unreadable` (the way on is `version.republish`, keeping today's build); one that
   * does not is marked `does-not-compile`, with today's problems. What it compiled to is kept as it
   * was. A failure (the compiler not answering) stops it; the next start goes on from there.
   */
  async judgePlans(): Promise<PlanJudgement[]> {
    const s = this.o.store;
    const out: PlanJudgement[] = [];
    for (const u of await s.unreadablePlans()) {
      const v = await s.version(u.project, u.version);
      if (v === undefined) throw new RegistryFault(`v${String(u.version)} of ${u.project} has an unreadable plan but is not in the Registry.`);
      const now = await compileProven(this.o.definitions, v.doc);
      if (now.compiled.runnable) {
        await s.markRepublish({ project: u.project, version: u.version, republish: 'plan-unreadable', problems: [unreadablePlan(u.format)] });
        out.push({ project: u.project, version: u.version, format: u.format, republish: 'plan-unreadable' });
      } else {
        await s.markRepublish({ project: u.project, version: u.version, republish: 'does-not-compile', problems: now.compiled.problems });
        const [first] = now.compiled.problems;
        out.push({ project: u.project, version: u.version, format: u.format, republish: 'does-not-compile', problem: problemText(first), ...(first.rule === undefined ? {} : { rule: first.rule }) });
      }
    }
    return out;
  }

  /**
   * ADR-0064: one result, kept under the version's harness pin. Not a change to the design: the
   * project's revision does not move, and nothing else of the project is written. Its event,
   * `ResultRecorded`, carries the revision as it is, so open tabs read only the pin's results again.
   */
  private async recordResult(act: Act, b: Body<typeof RecordResult>): Promise<Result<unknown>> {
    const pin = await this.pinOf(b.project, b.version);
    if (!pin.ok) return pin;
    if (b.ran?.form === 'build' && b.ran.hash !== pin.value)
      return fail('refused', `v${String(b.version)} of ${b.project} was built as ${pin.value}, not ${b.ran.hash}. Record the result against the version whose build ran.`, { harness: pin.value });
    const row: ResultRow = {
      project: b.project,
      version: b.version,
      harness: pin.value,
      ...(b.ran === undefined ? {} : { ran: b.ran }),
      ...(b.context === undefined ? {} : { context: b.context }),
      task: b.task,
      trials: b.trials,
      successes: b.successes,
      ...(b.cost?.tokens === undefined ? {} : { tokens: b.cost.tokens }),
      ...(b.cost?.usd === undefined ? {} : { usd: b.cost.usd }),
      ...(b.note === undefined ? {} : { note: b.note }),
      ...(b.link === undefined ? {} : { link: b.link }),
      at: act.at,
      by: act.by,
    };
    const out = await this.o.store.recordResult({ key: act.key, requestHash: act.requestHash, at: act.at, since: keptSince(act.at), row, answer: recordedOf, event: (k, revision) => ({ ...this.eventBase(act), type: 'ResultRecorded', body: { project: k.project, revision, version: k.version, harness: k.harness, result: k.id } }) });
    switch (out.kind) {
      case 'written':
        return ok(out.answer);
      case 'replay':
        return this.replayed(act, out.recalled.requestHash, out.recalled.answer);
      case 'gone':
        return fail('not_found', `There is no live project ${b.project} in the Registry.`);
      case 'full':
        return out.bound === 'results'
          ? fail('refused', `The harness of v${String(b.version)} of ${b.project} holds ${String(REGISTRY_LIMITS.results)} results, as many as one harness may. Nothing was recorded.`, { bound: 'results' })
          : fail('refused', `The harness of v${String(b.version)} of ${b.project} has results for ${String(REGISTRY_LIMITS.resultTasks)} tasks, as many as one harness may; "${b.task}" would be one more. Record it under a task it has, or nothing was recorded.`, { bound: 'tasks' });
    }
  }

  /** ADR-0064: a result recorded by mistake stays, marked withdrawn, and no summary counts it. */
  private async withdrawResult(act: Act, b: Body<typeof WithdrawResult>): Promise<Result<unknown>> {
    const out = await this.o.store.withdrawResult({ key: act.key, requestHash: act.requestHash, at: act.at, since: keptSince(act.at), project: b.project, result: b.result, by: act.by, reason: b.reason, answer: recordedOf, event: (k, revision) => ({ ...this.eventBase(act), type: 'ResultWithdrawn', body: { project: k.project, revision, version: k.version, harness: k.harness, result: k.id } }) });
    switch (out.kind) {
      case 'written':
        return ok(out.answer);
      case 'replay':
        return this.replayed(act, out.recalled.requestHash, out.recalled.answer);
      case 'gone':
        return fail('not_found', `There is no result ${String(b.result)} of a live project ${b.project}.`);
    }
  }

  /**
   * The harness pin of a version of a live project (ADR-0064). A version whose kept plan this
   * FlowBench cannot read keeps its pin and its results; one that never had a build has nothing
   * that ran.
   */
  private async pinOf(project: string, version: number): Promise<Result<string>> {
    const p = await this.live(project);
    if (!p.ok) return p;
    const pin = await this.o.store.pin(project, version);
    if (pin !== undefined) return ok(pin);
    const v = await this.o.store.version(project, version);
    if (v === undefined) return noVersion(project, version, p.value.latest);
    return fail('refused', `v${String(version)} of ${project} has no harness: it never compiled, so no result can come from it.`);
  }

  /* ─────────── queries ─────────── */

  private async query(type: RegistryQueryType, raw: unknown): Promise<Result<unknown>> {
    const s = this.o.store;
    switch (type) {
      case 'project.list': {
        const b = RegistryQueries[type].safeParse(raw);
        if (!b.success) return badQuery(type, b.error);
        const rows = await s.projects(b.data.after, b.data.limit + 1);
        return ok(page(rows.map(summaryOf), b.data.limit, (x) => x.project));
      }
      case 'project.get': {
        const b = RegistryQueries[type].safeParse(raw);
        if (!b.success) return badQuery(type, b.error);
        const p = await this.live(b.data.project);
        return p.ok ? ok(summaryOf(p.value)) : p;
      }
      case 'draft.get': {
        const b = RegistryQueries[type].safeParse(raw);
        if (!b.success) return badQuery(type, b.error);
        const p = await this.live(b.data.project);
        if (!p.ok) return p;
        const doc = await s.draft(b.data.project);
        if (doc === undefined) return fail('not_found', `The draft of ${b.data.project} is not in the Registry.`);
        const answer: RegistryAnswer<'draft.get'> = { project: p.value.project, revision: p.value.revision, basedOn: p.value.basedOn, hash: p.value.draftHash, doc, savedAt: p.value.savedAt, branch: p.value.branch, ...(p.value.protected === undefined || p.value.protected.length === 0 ? {} : { protected: p.value.protected }) };
        return ok(answer);
      }
      case 'proposal.list': {
        const b = RegistryQueries[type].safeParse(raw);
        if (!b.success) return badQuery(type, b.error);
        const p = await this.live(b.data.project);
        if (!p.ok) return p;
        const answer: RegistryAnswer<'proposal.list'> = { items: (await s.proposals(b.data.project)).map(proposalSummary) };
        return ok(answer);
      }
      case 'proposal.get': {
        const b = RegistryQueries[type].safeParse(raw);
        if (!b.success) return badQuery(type, b.error);
        const p = await this.live(b.data.project);
        if (!p.ok) return p;
        const got = await s.proposal(b.data.project, b.data.proposal);
        if (got === undefined) return fail('not_found', `${b.data.project} has no open proposal ${b.data.proposal}: it was published or closed, or never opened.`);
        const parts = p.value.protected ?? [];
        const answer: RegistryAnswer<'proposal.get'> = { ...proposalSummary(got.row), doc: got.doc, ...(parts.length === 0 ? {} : { protected: parts }) };
        return ok(answer);
      }
      case 'version.list': {
        const b = RegistryQueries[type].safeParse(raw);
        if (!b.success) return badQuery(type, b.error);
        const p = await this.live(b.data.project);
        if (!p.ok) return p;
        const rows = await s.versions(b.data.project, b.data.before, b.data.limit + 1);
        return ok(page(rows.map(headOf), b.data.limit, (x) => x.version));
      }
      case 'version.get': {
        const b = RegistryQueries[type].safeParse(raw);
        if (!b.success) return badQuery(type, b.error);
        const p = await this.live(b.data.project);
        if (!p.ok) return p;
        const v = await s.version(b.data.project, b.data.version);
        if (v === undefined) return noVersion(b.data.project, b.data.version, p.value.latest);
        const answer: RegistryAnswer<'version.get'> = { ...headOf(v), doc: v.doc, problems: v.compiled.runnable ? [] : v.compiled.problems };
        return ok(answer);
      }
      case 'version.plan': {
        const b = RegistryQueries[type].safeParse(raw);
        if (!b.success) return badQuery(type, b.error);
        const p = await this.live(b.data.project);
        if (!p.ok) return p;
        const v = await s.version(b.data.project, b.data.version);
        if (v === undefined) return noVersion(b.data.project, b.data.version, p.value.latest);
        if (!v.compiled.runnable) {
          const why = v.compiled.republish;
          if (why === 'plan-unreadable')
            return fail('refused', `v${String(v.version)} of ${v.project} keeps a run plan in a format this FlowBench cannot read. Publish it again as v${String(p.value.latest + 1)}: the same workflow, built by today's compiler.`, { republish: why, problems: v.compiled.problems });
          if (why === 'does-not-compile')
            return fail('refused', `v${String(v.version)} of ${v.project} cannot run as it is kept, and today's compiler cannot build it: ${problemText(v.compiled.problems[0])} Open it as a draft, fix it and publish.`, { republish: why, problems: v.compiled.problems });
          return fail('refused', `v${String(v.version)} of ${v.project} does not compile, so it cannot run. The first problem: ${v.compiled.problems[0].message} Fix the draft and publish a new version.`, { problems: v.compiled.problems });
        }
        // What the store gives back is proven again (R4): a run starts only from a plan that holds.
        const plan = checkRunPlan(v.compiled.plan, v.doc.root);
        if (!plan.ok) throw new RegistryFault(`The Registry keeps a run plan for v${String(v.version)} of ${v.project} that no longer holds: ${plan.error.message}`);
        const answer: RegistryAnswer<'version.plan'> = { project: v.project, version: v.version, hash: v.hash, harness: v.compiled.harness, root: v.doc.root, plan: plan.value };
        return ok(answer);
      }
      case 'version.build': {
        const b = RegistryQueries[type].safeParse(raw);
        if (!b.success) return badQuery(type, b.error);
        const p = await this.live(b.data.project);
        if (!p.ok) return p;
        const v = await s.version(b.data.project, b.data.version);
        if (v === undefined) return noVersion(b.data.project, b.data.version, p.value.latest);
        if (!v.compiled.runnable) return fail('refused', `v${String(v.version)} of ${v.project} cannot run, so it has no build.`);
        const build = await s.build(v.compiled.harness);
        if (build === undefined) return fail('not_found', `The Registry keeps no build for v${String(v.version)} of ${v.project} (${v.compiled.harness}). It was published before builds were kept and the one-time upgrade has not recorded it yet.`);
        const answer: RegistryAnswer<'version.build'> = { project: v.project, version: v.version, harness: v.compiled.harness, build };
        return ok(answer);
      }
      case 'catalog.list': {
        const b = RegistryQueries[type].safeParse(raw);
        if (!b.success) return badQuery(type, b.error);
        const rows = await s.catalog(b.data.after, b.data.limit + 1);
        const entries = rows.map((r): CatalogEntry => ({ project: r.project.project, name: r.project.name, version: r.project.latest, hash: r.project.latestHash, runnable: r.runnable, doc: r.doc }));
        return ok(page(entries, b.data.limit, (x) => x.project));
      }
      case 'result.list': {
        const b = RegistryQueries[type].safeParse(raw);
        if (!b.success) return badQuery(type, b.error);
        const pin = await this.pinOf(b.data.project, b.data.version);
        if (!pin.ok) return pin;
        const rows = await s.results(b.data.project, pin.value, b.data.before, b.data.limit + 1);
        return ok(page(rows.map(recordedOf), b.data.limit, (x) => x.id));
      }
      case 'result.summary': {
        const b = RegistryQueries[type].safeParse(raw);
        if (!b.success) return badQuery(type, b.error);
        const pin = await this.pinOf(b.data.project, b.data.version);
        if (!pin.ok) return pin;
        const tasks = await s.resultTotals(b.data.project, pin.value, b.data.by);
        const answer: RegistryAnswer<'result.summary'> = {
          project: b.data.project,
          version: b.data.version,
          harness: pin.value,
          ...(b.data.by === undefined ? {} : { by: b.data.by }),
          tasks: tasks.map((t) => ({ task: t.task, ...(t.group === undefined ? {} : { group: t.group }), installed: t.installed, ...totalsOf(t) })),
        };
        const all = allOf(tasks);
        return ok(all === undefined ? answer : { ...answer, all });
      }
      case 'events.read': {
        const b = RegistryQueries[type].safeParse(raw);
        if (!b.success) return badQuery(type, b.error);
        const { items, last } = await s.events(b.data.after, b.data.limit);
        // read after the items: a write between the two only moves the head on
        const head = Math.max(await s.head(), last);
        const answer: RegistryAnswer<'events.read'> = { items, last, head };
        return ok(answer);
      }
    }
  }

  /* ─────────── parts ─────────── */

  /** A live project; with `expected`, also at that revision. */
  private async live(id: string, expected?: number): Promise<Result<ProjectRow>> {
    const p = await this.o.store.project(id);
    if (p === undefined) return fail('not_found', `There is no project ${id} in the Registry.`);
    if (p.deletedAt !== null) return fail('not_found', `Project ${id} was deleted on ${p.deletedAt}.`);
    if (expected !== undefined && expected !== p.revision) return stale(id, expected, p.revision);
    return ok(p);
  }

  private async versionRow(project: string, version: number, doc: WorkflowDocument, c: Canonical, note: string, by: string, at: string, line: { parent?: number; branch: string }): Promise<VersionRow> {
    const { compiled, build } = await compileProven(this.o.definitions, doc);
    return { project, version, hash: c.hash, note, publishedAt: at, by, compiler: this.o.definitions.compiler, runnable: compiled.runnable, doc, compiled, ...(build === undefined ? {} : { build }), ...line };
  }

  /** What every event this command writes starts with. */
  private eventBase(act: Act): { id: string; v: 1; at: string; stream: typeof REGISTRY_STREAM } {
    return { id: this.o.newId(), v: 1, at: act.at, stream: REGISTRY_STREAM };
  }

  private async write(act: Act, answer: unknown, change: Omit<Write, 'key' | 'requestHash' | 'answer' | 'at' | 'since'>): Promise<Result<unknown>> {
    const out = await this.o.store.write({ ...change, key: act.key, requestHash: act.requestHash, answer, at: act.at, since: keptSince(act.at) });
    switch (out.kind) {
      case 'written':
        return ok(answer);
      case 'replay':
        return this.replayed(act, out.recalled.requestHash, out.recalled.answer);
      case 'taken':
        return taken(change.project.project);
      case 'stale':
        return stale(change.project.project, typeof change.expected === 'number' ? change.expected : 0, out.revision);
      case 'nameTaken':
        return nameTaken(change.project.name, out.names);
      case 'notFirst':
        return NOT_FIRST;
      case 'proposalMoved':
        return fail('conflict', `Proposal ${change.closeProposal?.proposal ?? ''} of ${change.project.project} changed or was closed while it was published, so nothing was published. Read it again.`);
    }
  }

  /** The same key again: the first answer when it is the same request, else a refusal (G7). */
  private replayed(act: Act, requestHash: string, answer: unknown): Result<unknown> {
    if (requestHash !== act.requestHash) return fail('refused', `The idempotency key "${act.key}" was used for a different request. Use a new key for a new request.`);
    return ok(answer);
  }
}

/** A kept result as the contract answers it. */
function recordedOf(r: KeptResult): RecordedResult {
  const cost = r.tokens === undefined && r.usd === undefined ? undefined : { ...(r.tokens === undefined ? {} : { tokens: r.tokens }), ...(r.usd === undefined ? {} : { usd: r.usd }) };
  return {
    id: r.id,
    project: r.project,
    version: r.version,
    harness: r.harness,
    ...(r.ran === undefined ? {} : { ran: r.ran }),
    ...(r.context === undefined ? {} : { context: r.context }),
    task: r.task,
    trials: r.trials,
    successes: r.successes,
    ...(cost === undefined ? {} : { cost }),
    ...(r.note === undefined ? {} : { note: r.note }),
    ...(r.link === undefined ? {} : { link: r.link }),
    at: r.at,
    by: r.by,
    ...(r.withdrawn === undefined ? {} : { withdrawn: r.withdrawn }),
  };
}

/** One task's totals with its rate and the rate's 95% interval. */
function totalsOf(t: Omit<TaskTotals, 'task' | 'group' | 'installed'>): ResultTotals {
  return {
    records: t.records,
    trials: t.trials,
    successes: t.successes,
    ...successInterval(t.successes, t.trials),
    ...(t.tokens === undefined ? {} : { tokens: t.tokens }),
    ...(t.usd === undefined ? {} : { usd: t.usd }),
  };
}

/** Every task's totals added up, or undefined when there are none. */
function allOf(tasks: readonly TaskTotals[]): ResultTotals | undefined {
  if (tasks.length === 0) return undefined;
  const add = (a: { total: number; trials: number } | undefined, b: { total: number; trials: number } | undefined) => (a === undefined ? b : b === undefined ? a : { total: a.total + b.total, trials: a.trials + b.trials });
  const sum = tasks.reduce<Omit<TaskTotals, 'task' | 'group' | 'installed'>>(
    (acc, t) => {
      const tokens = add(acc.tokens, t.tokens);
      const usd = add(acc.usd, t.usd);
      return { records: acc.records + t.records, trials: acc.trials + t.trials, successes: acc.successes + t.successes, ...(tokens === undefined ? {} : { tokens }), ...(usd === undefined ? {} : { usd }) };
    },
    { records: 0, trials: 0, successes: 0 },
  );
  return totalsOf(sum);
}

/** The one-time fix that gives back names the old publish overwrote. */
export const RESTORE_NAMES = 'restore-publish-renames';

/** What `restoreNames` did for one project: `restored`, or kept because the name is `inUse` by another live project, or the project `changed` meanwhile. */
export interface NameRestore {
  project: string;
  from: string;
  to: string;
  outcome: 'restored' | 'inUse' | 'changed';
}

/** The one-time upgrade that records every version's build (ADR-0058). */
export const RECORD_BUILDS = 'record-builds';

/** What `recordBuilds` did for one version: its build `recorded` under a new pin, or marked to `republish`. */
export interface BuildRecord {
  project: string;
  version: number;
  outcome: 'recorded' | 'republish';
  previous: string;
  harness?: string;
  /** Why it must be published again: the compiler's first problem with it, where it is first. */
  problem?: string;
  /** The compile rule behind `problem`, for grouping (never in the line). */
  rule?: string;
}

/** One line for the service log. */
export function buildRecordLine(r: BuildRecord): string {
  if (r.outcome === 'recorded') return `Registry: v${String(r.version)} of ${r.project}: build recorded with today's compiler (pin ${r.harness ?? ''}, was ${r.previous}).`;
  return `Registry: v${String(r.version)} of ${r.project}: today's compiler cannot build it (${r.problem ?? 'no problem named'}); it must be published again to run.`;
}

/** What `judgePlans` did for one version whose kept plan is in a format this FlowBench cannot read. */
export interface PlanJudgement {
  project: string;
  version: number;
  /** The format its kept plan is in ('none' when it names none). */
  format: string;
  republish: Reason;
  /** For `does-not-compile`: today's compiler's first problem with it. */
  problem?: string;
  /** The compile rule behind `problem`, for grouping (never in the line). */
  rule?: string;
}

/** One line for the service log. */
export function planJudgementLine(j: PlanJudgement): string {
  const what = `Registry: v${String(j.version)} of ${j.project}: its run plan is in the format ${j.format}, which this FlowBench cannot read`;
  if (j.republish === 'plan-unreadable') return `${what}; it compiles today, so publishing it again as a new version makes it run.`;
  return `${what}, and today's compiler cannot build it (${j.problem ?? 'no problem named'}); open it as a draft, fix it and publish.`;
}

/** A problem in one line: where it is first, then what. */
function problemText(p: Problem): string {
  return `${p.where === undefined ? '' : `${p.where}: `}${p.message}`;
}

/** One line for the service log. */
export function nameRestoreLine(r: NameRestore): string {
  const what = `project ${r.project}: "${r.from}" was its harness name, set by an old publish; its name before was "${r.to}"`;
  if (r.outcome === 'restored') return `Registry: restored ${what}.`;
  if (r.outcome === 'inUse') return `Registry: kept ${what}, which another project uses now. Rename one in Project settings.`;
  return `Registry: kept ${what}; it changed since, so the newer name stays.`;
}

/** What `upgradeDrafts` did for one project's draft: `upgraded` (saved in the new format), `reset` to the version it started from (it differed only in format), or left because the project `changed` meanwhile. */
export interface DraftUpgrade {
  project: string;
  outcome: 'upgraded' | 'reset' | 'changed';
  /** What the upgrade changed, in words. */
  what: string;
}

/** One line for the service log. */
export function draftUpgradeLine(fix: string, u: DraftUpgrade): string {
  if (u.outcome === 'reset') return `Registry: ${fix}: project ${u.project}'s draft differed from the version it started from only in format; it is that version again.`;
  if (u.outcome === 'upgraded') return `Registry: ${fix}: project ${u.project}'s draft is in the current format (${u.what}).`;
  return `Registry: ${fix}: project ${u.project} changed meanwhile; its draft is left as it is.`;
}

/** Pages of projects read at a time, and the most pages one read takes (every loop bounded). */
const PROJECT_PAGE = 200;
const MAX_PROJECT_PAGES = 100_000;

/** Every live project, in id order. */
async function allProjects(s: RegistryStore): Promise<ProjectRow[]> {
  const out: ProjectRow[] = [];
  for (let i = 0; i < MAX_PROJECT_PAGES; i++) {
    const page = await s.projects(out.at(-1)?.project, PROJECT_PAGE);
    out.push(...page);
    if (page.length < PROJECT_PAGE) return out;
  }
  throw new RegistryFault(`The Registry holds more than ${String(PROJECT_PAGE * MAX_PROJECT_PAGES)} live projects, more than one read takes.`);
}

/** Pages of events read at a time, and the most pages one read takes (every loop bounded). */
const EVENT_PAGE = 500;
const MAX_EVENT_PAGES = 1_000_000;

/** Every event in the stream, in order. */
/** Every version of `project`, newest first (bounded like every other read). */
async function allVersions(s: RegistryStore, project: string): Promise<VersionHead[]> {
  const out: VersionHead[] = [];
  for (let i = 0; i < MAX_PROJECT_PAGES; i++) {
    const page = await s.versions(project, out.at(-1)?.version, PROJECT_PAGE);
    out.push(...page);
    if (page.length < PROJECT_PAGE) return out;
  }
  throw new RegistryFault(`Project ${project} holds more than ${String(PROJECT_PAGE * MAX_PROJECT_PAGES)} versions, more than one read takes.`);
}

async function allEvents(s: RegistryStore): Promise<RegistryEvent[]> {
  const out: RegistryEvent[] = [];
  let after = 0;
  for (let i = 0; i < MAX_EVENT_PAGES; i++) {
    const page = await s.events(after, EVENT_PAGE);
    out.push(...page.items);
    after = page.last;
    if (page.read < EVENT_PAGE) return out;
  }
  throw new RegistryFault(`The Registry's event stream holds more than ${String(EVENT_PAGE * MAX_EVENT_PAGES)} events, more than one read takes.`);
}

/* ─────────── refusals, said plainly ─────────── */

/** The starter project lost its race to another one (G18): the caller answers with the first live project instead. */
const NOT_FIRST: Failure = fail('conflict', 'Another request made the first project meanwhile.');

/** A document a command carries, within the document bounds (G1); the request's own bounds are wider. */
function docOf(type: RegistryCommandType, doc: unknown, where: string): Result<Canonical> {
  const c = canonicalOf(doc, where);
  return c.ok ? ok(c.value) : fail('invalid', `${type}: ${c.where} ${c.problem}.`);
}

/** A document read back from the store: its hash and text. That it does not hold is a fault, never a refusal of the caller. */
function proven(doc: unknown): Canonical {
  const c = canonicalOf(doc);
  if (!c.ok) throw new RegistryFault(`A document the Registry had proven does not hold: ${c.where} ${c.problem}.`);
  return c.value;
}

function badQuery(type: string, e: z.ZodError): Failure {
  return fail('invalid', `${type}: ${issuesText(e.issues)}.`);
}

function taken(project: string): Failure {
  return fail('refused', `The project id ${project} is taken (ids are never reused, even after a delete). Pick another id.`);
}

/** G17: a name another live project uses, with the first free "<name> <n>" to use instead. */
function nameTaken(name: string, names: readonly string[]): Failure {
  const used = new Set(names.map(nameKey));
  const base = name.trim().replace(/\s+\d+$/u, '');
  let n = 2;
  while (used.has(nameKey(`${base} ${String(n)}`))) n++; // ends: each pass skips one used name, and there are names.length of them
  const suggestion = `${base} ${String(n)}`;
  return fail('refused', `A project named "${name.trim()}" already exists. Pick another name, such as "${suggestion}".`, { suggestion });
}

/** ADR-0066: a save that changed protected parts, naming each. */
function protectedRefusal(project: string, changed: ProtectedPart[]): Failure {
  return refuse(
    REASONS.protectedPart,
    'refused',
    `This save changes ${changed.map(protectedPartWords).join(', ')}, which a person protected in ${project}, so nothing was saved. Keep ${changed.length === 1 ? 'it' : 'them'} as ${changed.length === 1 ? 'it is' : 'they are'} and save again: only a person can change a protected part.`,
    { parts: changed },
  );
}

/** ADR-0067: a proposal that moved since it was read. */
function proposalStale(project: string, proposal: string, expected: number, now: number): Failure {
  return fail('conflict', `Proposal ${proposal} of ${project} changed since you read it: you read revision ${String(expected)}, it is now at ${String(now)}. Read it again, then make your change.`, { revision: now });
}

function stale(project: string, expected: number, now: number): Failure {
  return fail('conflict', `${project} changed since you read it: you read revision ${String(expected)}, it is now at ${String(now)}. Read it again, then make your change.`, { revision: now });
}

function noVersion(project: string, version: number, latest: number): Failure {
  return fail('not_found', `${project} has no v${String(version)}; its newest is v${String(latest)}.`);
}

/** A page: at most `limit` items, and `next` when the store gave one more (it is asked for limit + 1). */
function page<T, C>(rows: T[], limit: number, cursor: (x: T) => C): { items: T[]; next?: C } {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return rows.length > limit && last !== undefined ? { items, next: cursor(last) } : { items };
}

function errorOf(e: unknown): Error {
  return e instanceof Error ? e : new Error(`A value that is not an Error was thrown: ${String(e)}`);
}
