/**
 * The Registry contract, `registry/1.1` (docs/registry-spec.md): what every client and service
 * may ask the Registry, and what it answers. The Registry keeps projects, their one shared draft,
 * and their published versions (frozen, with the run plan they compile to, or the problems that
 * stop them compiling). The catalog is a read of the newest version of every project: nobody
 * writes it.
 *
 * Every body here is proven at the boundary (R4) by the Registry, and every answer can be proven
 * by the client with the schema in `RegistryAnswers`.
 */
import { z } from 'zod';
import { mustUnderstand, readAnswer, readEvent, type SkippedEvent } from './readers.js';
import { fail, ok, type Result } from './envelope.js';
import { RunPlanSchema } from './runplan.js';
import { VERSIONS } from './versions.gen.js';

/** The contract this file defines (ADR-0003: a minor only adds, a major breaks). */
// The version is worked out from changes/registry/ (one file per change, ADR-0055 item 7); that folder is its history.
export const REGISTRY_CONTRACT = VERSIONS.registry;
/** The service name in a hello. */
export const REGISTRY_SERVICE = 'registry';
/** The one event stream the Registry writes: every change of every project, in one order (G13). */
export const REGISTRY_STREAM = 'registry';

/**
 * The bounds the Registry is proven against (rule R5; each is an assumption in docs/assumptions.md).
 * Reaching one is a refusal that names it, never a silent cut.
 */
export const REGISTRY_LIMITS = {
  /** G1: a workflow document, as JSON text in UTF-8. */
  docBytes: 4 * 1024 * 1024,
  /** G1: how deep a workflow document's JSON may nest. */
  docDepth: 64,
  /** G2: items in one page of a list. */
  page: 100,
  /** G3: versions one project may hold. */
  versions: 10_000,
  /** G4: versions one import may bring. */
  importVersions: 200,
  /** G5: a project's display name. */
  nameChars: 200,
  /** G5: a version's note. */
  noteChars: 2_000,
  /** G6: problems kept for a version that does not compile, and the length of each. */
  problems: 50,
  problemChars: 2_000,
  /** G7: an idempotency key. */
  keyChars: 200,
  /** G21: a result's task name. */
  taskChars: 200,
  /** G21: trials in one result. */
  trials: 1_000_000,
  /** G21: results one harness pin of a project may hold, and the tasks among them. */
  results: 100_000,
  resultTasks: 1_000,
  /** G21: a result's link to its evidence. */
  linkChars: 2_000,
  /** G21: a result's context: how many keys, and the length of each key and value. */
  contextKeys: 20,
  contextKeyChars: 64,
  contextValueChars: 200,
  /** G21: tokens one result may report: `results` of them sum to at most 9 × 10^15, under 2^53, so a pin's total stays exact. */
  tokens: 9e10,
  /** G22: branches one project may hold (ADR-0065): the distinct names on its versions and draft. */
  branches: 200,
  /** G22: a branch's name. */
  branchChars: 40,
  /** G23: parts one project may protect from agents (ADR-0066). */
  protectedParts: 200,
  /** G23: a protected part's collection key, and its names and ids. */
  partKeyChars: 64,
  partChars: 200,
  /** G24: open proposals one project may hold, and of them, opened with a grant (ADR-0067). */
  proposals: 20,
  grantProposals: 5,
} as const;

/** The page size when a list names none (G2). */
export const DEFAULT_PAGE = 50;

/** A project's id: lower-case letters, digits and dashes, starting with a letter or digit, 1 to 64 long (G5). Never reused (G8). */
export const ProjectId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'a project id is 1 to 64 lower-case letters, digits or dashes, not starting with a dash');
export type ProjectId = z.infer<typeof ProjectId>;

/** How many changes a project has had. Every change adds one; a write names the revision it read (G12). */
export const Revision = z.number().int().min(1);
/** A version number: v1, v2, … with no gaps, never reused. */
export const VersionNumber = z.number().int().min(1).max(REGISTRY_LIMITS.versions);
/** A document's identity: SHA-256 over its canonical JSON (G10). */
export const DocHash = z.string().regex(/^sha256:[0-9a-f]{64}$/, 'a hash is "sha256:" and 64 lower-case hex digits');
/** A moment, in UTC, as ISO 8601 with milliseconds. */
/** ADR-0065: a branch's name. Every project starts on `main`. */
export const BranchName = z
  .string()
  .max(REGISTRY_LIMITS.branchChars)
  .regex(/^[a-z0-9][a-z0-9._-]*$/u, 'a branch name is 1 to 40 lower-case letters, digits, ".", "_" or "-", starting with a letter or digit');
export type BranchName = z.infer<typeof BranchName>;
/** The branch every project starts on, and the one versions from before branches are on. */
export const MAIN_BRANCH = 'main';

export const Instant = z.iso.datetime({ offset: false, precision: 3 });
const Name = z.string().trim().min(1).max(REGISTRY_LIMITS.nameChars);
const Note = z.string().max(REGISTRY_LIMITS.noteChars);
const Limit = z.number().int().min(1).max(REGISTRY_LIMITS.page).default(DEFAULT_PAGE);

/**
 * A workflow document (`flowbench.workflow/v1`) as the Registry proves it: the outer shape every
 * reader relies on. A draft may be unfinished, so the full workflow schema and the compile rules
 * are the compiler's to judge, at publish (the Registry's `Definitions` port). Every other field
 * is kept exactly as sent.
 */
export const WorkflowDocument = z.looseObject({
  format: z.literal('flowbench.workflow/v1'),
  harness: z.looseObject({ name: z.string() }),
  library: z.looseObject({}),
  workflows: z.array(z.unknown()),
  root: z.string().min(1),
});
export type WorkflowDocument = z.infer<typeof WorkflowDocument>;

/** Why a version does not compile: one compiler finding, in its words (G6). */
export const Problem = z.strictObject({
  message: z.string().min(1).max(REGISTRY_LIMITS.problemChars),
  where: z.string().max(REGISTRY_LIMITS.problemChars).optional(),
  /** The compile rule that found it (`F31`), kept so a reason can be grouped and looked up; never shown as text. */
  rule: z.string().min(1).max(32).exactOptional(),
});
export type Problem = z.infer<typeof Problem>;

/* ─────────── commands: they change state; each carries an idempotency key. Each is marked a
   command (ADR-0055): the Registry may accept more within a minor, never less. ─────────── */

/**
 * Make a project: its first version (v1) is `doc`, and its draft starts there. The Registry makes
 * its id when `project` is left out (ADR-0052; registry/1.2): the name is free text, the id is
 * the system's. A name already used by a live project, compared case-insensitively, is refused
 * with a free one to use instead (`details.suggestion`, G17).
 */
export const CreateProject = z.strictObject({ project: ProjectId.optional(), name: Name, doc: WorkflowDocument, note: Note }).meta({ direction: 'command' });
/** Replace the project's draft with `doc`, if nobody changed the project since `expectedRevision`. */
/** `keep: "protected"` (ADR-0066): the save may not change a part the project protects; the Gateway sets it on an agent's save. */
export const SaveDraft = z.strictObject({ project: ProjectId, expectedRevision: Revision, doc: WorkflowDocument, keep: z.literal('protected').exactOptional() }).meta({ direction: 'command' });
/** Freeze the draft as the next version. Refused when the draft equals the newest version (G11). */
export const PublishVersion = z.strictObject({ project: ProjectId, expectedRevision: Revision, note: Note }).meta({ direction: 'command' });
/** Set the draft to what version `version` holds (discard a draft, or start from an earlier version). */
/**
 * The draft starts again from `version` (ADR-0065). `branch`: a new name starts a branch there; an
 * existing one is accepted only at its head; none keeps the version's own branch.
 */
export const ResetDraft = z.strictObject({ project: ProjectId, expectedRevision: Revision, version: VersionNumber, branch: BranchName.exactOptional() }).meta({ direction: 'command' });
/**
 * Publish version `version` again as the next version, its document unchanged, compiled by the
 * compiler the Registry has now (ADR-0058, P7-2). Only for a version marked `plan-unreadable`: its
 * kept plan is in a format this FlowBench cannot read, and its document compiles today. Refused for
 * any other version, naming why. The draft is not touched; every version stays frozen (invariant 1).
 */
export const RepublishVersion = z.strictObject({ project: ProjectId, expectedRevision: Revision, version: VersionNumber }).meta({ direction: 'command' });
/** What two project names are compared by (G17): case and spacing do not make a name new. */
export function projectNameKey(name: string): string {
  return name.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

/**
 * The first project (ADR-0052 review): made by the Registry itself, once, when it has no live
 * project, in one write; otherwise nothing is made and the answer is the first live project. Every
 * client may ask it at start and all get the same project; nobody is refused (G18).
 */
export const StarterProject = z.strictObject({ name: Name, doc: WorkflowDocument, note: Note }).meta({ direction: 'command' });

/** Rename a project; a name another live project uses is refused as on create (G17). */
/* ─────────── protected parts (ADR-0066): what an agent's save may not change ─────────── */

const PartText = z.string().min(1).max(REGISTRY_LIMITS.partChars);
/**
 * One part of a project a person keeps as written: a Library entity (any collection of the
 * document's `library`, by name), a workflow (by id), a step (by workflow and step id, with its
 * connections) or a parameter (by name).
 */
export const ProtectedPart = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('entity'), collection: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]*$/u, 'a collection is a key of the library: letters, digits, "_" or "-"').max(REGISTRY_LIMITS.partKeyChars), name: PartText }),
  z.strictObject({ kind: z.literal('workflow'), workflow: PartText }),
  z.strictObject({ kind: z.literal('step'), workflow: PartText, step: PartText }),
  z.strictObject({ kind: z.literal('param'), name: PartText }),
]);
export type ProtectedPart = z.infer<typeof ProtectedPart>;
const ProtectedParts = z.array(ProtectedPart).max(REGISTRY_LIMITS.protectedParts);

/** One protected part in plain words, as a person or an agent reads it. */
export function protectedPartWords(p: ProtectedPart): string {
  switch (p.kind) {
    case 'entity':
      return `${p.collection} "${p.name}"`;
    case 'workflow':
      return `workflow "${p.workflow}"`;
    case 'step':
      return `step "${p.step}" in workflow "${p.workflow}" (with its connections)`;
    case 'param':
      return `parameter "${p.name}"`;
  }
}

/** The whole list a project protects, replacing the one it had (ADR-0066). A person's command: a grant never reaches it. */
export const ProtectProject = z.strictObject({ project: ProjectId, expectedRevision: Revision, parts: ProtectedParts }).meta({ direction: 'command' });

export const RenameProject = z.strictObject({ project: ProjectId, expectedRevision: Revision, name: Name }).meta({ direction: 'command' });
/** Retire a project (G8): it leaves every list, its id is never reused, and its versions are kept. */
export const DeleteProject = z.strictObject({ project: ProjectId, expectedRevision: Revision }).meta({ direction: 'command' });
/**
 * Bring a project from elsewhere (the browser storage of the old app, once) with its history: each
 * version keeps its number, time and note. Numbers rise strictly; the draft starts on the newest.
 */
export const ImportProject = z.strictObject({
  project: ProjectId,
  name: Name,
  versions: z
    .array(z.strictObject({ version: VersionNumber, at: Instant, note: Note, doc: WorkflowDocument }))
    .min(1)
    .max(REGISTRY_LIMITS.importVersions),
  draft: WorkflowDocument,
}).meta({ direction: 'command' });

/* ─────────── results (ADR-0064): what a version's harness achieved, recorded by whoever ran it ─────────── */

/** What a result is about: a task, in the words of whoever ran it (G21). */
export const ResultTask = z.string().trim().min(1).max(REGISTRY_LIMITS.taskChars);
/** What the trials of one result cost, as far as the runner knows: tokens, US dollars, or both. */
export const ResultCost = z
  .strictObject({ tokens: z.number().int().min(0).max(REGISTRY_LIMITS.tokens).exactOptional(), usd: z.number().min(0).max(1e12).exactOptional() })
  .refine((c) => c.tokens !== undefined || c.usd !== undefined, { error: 'a cost names tokens, usd or both' });
export type ResultCost = z.infer<typeof ResultCost>;
/** Where a result's evidence lives: an http(s) address. */
export const ResultLink = z.url({ protocol: /^https?$/u }).max(REGISTRY_LIMITS.linkChars);

/**
 * What ran, as the runner knows it (ADR-0064). `build`: the version's own build, dressed by a run
 * (its hash is the pin, and another hash is refused). `installed`: the harness compiled at install
 * time (`harness.lock.json`), whose hash is the installable form's and never the pin; it is kept as
 * said. `compiler` names the compiler that made it, when known.
 */
export const ResultRan = z.strictObject({
  form: z.enum(['build', 'installed']),
  hash: DocHash,
  compiler: z.string().trim().min(1).max(REGISTRY_LIMITS.contextValueChars).exactOptional(),
});
export type ResultRan = z.infer<typeof ResultRan>;
/**
 * What the pin leaves out but a result may depend on (ADR-0064): the runner and its version, the
 * model actually used, the kit version, repository settings, the repository commit. Free keys, so
 * any runner can say what it knows; `result.summary` can split by one.
 */
export const ContextKey = z.string().regex(/^[a-z][a-z0-9_-]*$/u, 'a context key is lower-case letters, digits, "_" or "-", starting with a letter').max(REGISTRY_LIMITS.contextKeyChars);
export const ResultContext = z
  .record(ContextKey, z.string().trim().min(1).max(REGISTRY_LIMITS.contextValueChars))
  .refine((c) => Object.keys(c).length <= REGISTRY_LIMITS.contextKeys, { error: `a context has at most ${String(REGISTRY_LIMITS.contextKeys)} keys` });
export type ResultContext = z.infer<typeof ResultContext>;

/**
 * Record one result against a version (ADR-0064): `trials` tries of `task`, `successes` of them
 * succeeded. It is kept under the version's harness pin, so versions with one harness share it.
 * `ran` says what ran: a `build` whose hash is not the pin is refused. The project's revision does
 * not move.
 */
export const RecordResult = z
  .strictObject({
    project: ProjectId,
    version: VersionNumber,
    ran: ResultRan.exactOptional(),
    context: ResultContext.exactOptional(),
    task: ResultTask,
    trials: z.number().int().min(1).max(REGISTRY_LIMITS.trials),
    successes: z.number().int().min(0).max(REGISTRY_LIMITS.trials),
    cost: ResultCost.exactOptional(),
    note: Note.exactOptional(),
    link: ResultLink.exactOptional(),
  })
  .refine((r) => r.successes <= r.trials, { error: 'successes cannot be more than trials' })
  .meta({ direction: 'command' });

/** Withdraw a result recorded by mistake (ADR-0064): it stays, marked, and no summary counts it. Once withdrawn it stays withdrawn. */
export const WithdrawResult = z.strictObject({ project: ProjectId, result: z.number().int().min(1), reason: z.string().trim().min(1).max(REGISTRY_LIMITS.noteChars) }).meta({ direction: 'command' });

/* ─────────── proposals (ADR-0067): named drafts beside the project's draft, each published on its own ─────────── */

/** A proposal's name: the rules of a branch name (ADR-0065), unique among a project's open proposals. */
export const ProposalName = BranchName;
/** Set by the Gateway on what a grant sends (an agent's): absent for a person's own request. */
const Via = z.literal('grant');

/**
 * Open a proposal holding version `version`'s document, to publish onto `branch` (a new name; an
 * existing one only at its head; absent: the version's own branch, only when the version is its head).
 */
export const OpenProposal = z.strictObject({ project: ProjectId, proposal: ProposalName, version: VersionNumber, branch: BranchName.exactOptional(), via: Via.exactOptional() }).meta({ direction: 'command' });
/** Replace a proposal's document from the proposal's revision; as `draft.save` (N7, G14, `keep`). */
export const SaveProposal = z.strictObject({ project: ProjectId, proposal: ProposalName, expectedRevision: Revision, doc: WorkflowDocument, keep: z.literal('protected').exactOptional(), via: Via.exactOptional() }).meta({ direction: 'command' });
/** Publish a proposal as the next version and close it: `expectedRevision` is the proposal's, `projectRevision` the project's. */
export const PublishProposal = z.strictObject({ project: ProjectId, proposal: ProposalName, expectedRevision: Revision, projectRevision: Revision, note: Note }).meta({ direction: 'command' });
/** Close a proposal without publishing it. */
export const CloseProposal = z.strictObject({ project: ProjectId, proposal: ProposalName, expectedRevision: Revision }).meta({ direction: 'command' });

export const RegistryCommands = {
  'project.create': CreateProject,
  'draft.save': SaveDraft,
  'version.publish': PublishVersion,
  'version.republish': RepublishVersion,
  'draft.reset': ResetDraft,
  'project.rename': RenameProject,
  'project.protect': ProtectProject,
  'project.delete': DeleteProject,
  'project.import': ImportProject,
  'project.starter': StarterProject,
  'result.record': RecordResult,
  'result.withdraw': WithdrawResult,
  'proposal.open': OpenProposal,
  'proposal.save': SaveProposal,
  'proposal.publish': PublishProposal,
  'proposal.close': CloseProposal,
} as const;
export type RegistryCommandType = keyof typeof RegistryCommands;

/* ─────────── queries: they change nothing ─────────── */

const OfProject = z.strictObject({ project: ProjectId });
const OfVersion = z.strictObject({ project: ProjectId, version: VersionNumber });

export const RegistryQueries = {
  /** Live projects in id order, a page at a time: `after` is the last id of the page before. */
  'project.list': z.strictObject({ after: ProjectId.optional(), limit: Limit }),
  'project.get': OfProject,
  'draft.get': OfProject,
  /** Versions newest first: `before` is the last number of the page before. */
  'version.list': z.strictObject({ project: ProjectId, before: VersionNumber.optional(), limit: Limit }),
  'version.get': OfVersion,
  /** The proven run plan of a version that compiles (what the engine starts a run with). */
  'version.plan': OfVersion,
  /** The build a runnable version dresses (ADR-0058). */
  'version.build': OfVersion,
  /** Every live project at its newest version, in id order (what Find and MCP search). */
  'catalog.list': z.strictObject({ after: ProjectId.optional(), limit: Limit }),
  /** The results kept under a version's harness pin, newest first: `before` is the last id of the page before (ADR-0064). */
  'result.list': z.strictObject({ project: ProjectId, version: VersionNumber, before: z.number().int().min(1).optional(), limit: Limit }),
  /**
   * A version's results rolled up per task, with each success rate's 95% interval (ADR-0064). `by`
   * names a context key: each task is split by its value (results without it form their own row).
   */
  'result.summary': z.strictObject({ project: ProjectId, version: VersionNumber, by: ContextKey.optional() }),
  /** A project's open proposals, without their documents (at most 20: one page). */
  'proposal.list': OfProject,
  /** One open proposal with its document. */
  'proposal.get': z.strictObject({ project: ProjectId, proposal: ProposalName }),
  /** The Registry's events after `after` (0 = from the start), in order. */
  'events.read': z.strictObject({ after: z.number().int().min(0), limit: Limit }),
} as const;
export type RegistryQueryType = keyof typeof RegistryQueries;

/* ─────────── answers ─────────── */

export const ProjectSummary = z.strictObject({
  project: ProjectId,
  name: Name,
  revision: Revision,
  /** The newest version. */
  latest: VersionNumber,
  /** The version the draft started from (the newest, unless reset to an earlier one). */
  basedOn: VersionNumber,
  /** True when the draft differs from the newest version (by hash). A draft on a branch compares with its parent instead (ADR-0065). */
  draftChanged: z.boolean(),
  /** ADR-0065: the branch the draft is on (a Registry from before branches names none: `main`). */
  branch: BranchName.exactOptional(),
  /** ADR-0066: the parts an agent's save may not change (none named: none). */
  protected: ProtectedParts.exactOptional(),
  createdAt: Instant,
  updatedAt: Instant,
});
export type ProjectSummary = z.infer<typeof ProjectSummary>;

export const Draft = z.strictObject({ project: ProjectId, revision: Revision, basedOn: VersionNumber, hash: DocHash, doc: WorkflowDocument, savedAt: Instant, branch: BranchName.exactOptional(), protected: ProtectedParts.exactOptional() });
export type Draft = z.infer<typeof Draft>;

/**
 * A version's build as the Registry keeps it (ADR-0058): the harness its document compiled to, kept
 * under its pin and dressed as it is, never compiled again. The compiler proves it again, file by
 * file, when it is dressed (its own `HarnessBuild`); here it is only carried.
 */
export const KeptBuild = z.strictObject({
  source: DocHash,
  files: z
    .array(z.strictObject({ path: z.string().min(1), target: z.string().min(1).exactOptional(), policy: z.string().min(1), executable: z.boolean(), sha256: z.string().regex(/^[0-9a-f]{64}$/), content: z.string() }))
    .min(1),
});
export type KeptBuild = z.infer<typeof KeptBuild>;

/** A version's build recorded by the one-time upgrade (ADR-0058): by which compiler, when, and the pin it had before. */
export const Rebuilt = z.strictObject({ compiler: z.string().min(1), at: Instant, previous: DocHash });
export type Rebuilt = z.infer<typeof Rebuilt>;

/**
 * Why a version cannot run as it is kept (ADR-0058, P7-2), and so what a person does about it:
 *
 * - `does-not-compile`: today's compiler cannot build its document (the one-time upgrade found no
 *   build, or its plan is unreadable and the document no longer compiles). The way on is to open it
 *   as a draft, fix it and publish; `version.republish` refuses it, naming the first problem.
 * - `plan-unreadable`: its kept plan is in a format this FlowBench cannot read, and its document
 *   compiles today. The way on is `version.republish`: the same document as the next version, with
 *   today's build.
 * - `build-missing`: what a Registry before these two sent for `does-not-compile`; read it as that
 *   (`republishReason`). This Registry never sends it.
 *
 * Must-understand (ADR-0055 item 1): a reader that meets a reason it does not know refuses the
 * record in plain words, never reading a version that cannot run as one that can.
 */
export const Republish = mustUnderstand(['build-missing', 'does-not-compile', 'plan-unreadable'], (v) => `A version cannot run for a reason this FlowBench does not know ("${v}"): update FlowBench.`);
export type Republish = z.infer<typeof Republish>;
/** The reason as this FlowBench acts on it: an older Registry's `build-missing` is `does-not-compile`. */
export const republishReason = (r: Republish): 'does-not-compile' | 'plan-unreadable' => (r === 'build-missing' ? 'does-not-compile' : r);

/** An open proposal (ADR-0067): `revision` is its own; `by` the person it was opened for; `via` set when a grant opened it. */
export const ProposalSummary = z.strictObject({
  project: ProjectId,
  proposal: ProposalName,
  revision: Revision,
  basedOn: VersionNumber,
  branch: BranchName,
  hash: DocHash,
  by: z.string().min(1),
  via: Via.exactOptional(),
  openedAt: Instant,
  savedAt: Instant,
});
export type ProposalSummary = z.infer<typeof ProposalSummary>;
/** `protected`: the project's protected parts (ADR-0066), so an agent working in a proposal sees them as it does in the draft. */
export const Proposal = z.strictObject({ ...ProposalSummary.shape, doc: WorkflowDocument, protected: ProtectedParts.exactOptional() });

export const VersionSummary = z.strictObject({
  project: ProjectId,
  version: VersionNumber,
  hash: DocHash,
  note: Note,
  publishedAt: Instant,
  /** Who published it: the person when one acted, else the client. */
  by: z.string().min(1),
  /** True when it compiled to a run plan; a version that is not runnable keeps its problems instead. */
  runnable: z.boolean(),
  /** The compiler that judged it, as the Definitions port names itself. */
  compiler: z.string().min(1),
  /** Its build was recorded by the one-time upgrade, not at publish (ADR-0058). */
  rebuilt: Rebuilt.exactOptional(),
  /** Set when it cannot run until it is published again, and why. */
  republish: Republish.exactOptional(),
  /** ADR-0065: the version its draft started from; none for version 1 and versions from before it was recorded. */
  parent: VersionNumber.exactOptional(),
  /** ADR-0065: the branch it is on (a Registry from before branches names none: `main`). */
  branch: BranchName.exactOptional(),
});
export type VersionSummary = z.infer<typeof VersionSummary>;

export const PublishedVersion = z.strictObject({ ...VersionSummary.shape, doc: WorkflowDocument, problems: z.array(Problem).max(REGISTRY_LIMITS.problems) });
export type PublishedVersion = z.infer<typeof PublishedVersion>;

/**
 * What a run starts from: the version's plan, proven again on the way out, the hash of the document
 * it pins, and (1.1) the hash of the compiled harness the plan runs with, as the compiler gave it when
 * the version was published (`StartRun.harness`, finding F3).
 */
export const VersionPlan = z.strictObject({ project: ProjectId, version: VersionNumber, hash: DocHash, harness: DocHash, root: z.string().min(1), plan: RunPlanSchema });
export type VersionPlan = z.infer<typeof VersionPlan>;

/** A version's build (ADR-0058): what a run dresses, with the pin it hashes to. */
export const VersionBuild = z.strictObject({ project: ProjectId, version: VersionNumber, harness: DocHash, build: KeptBuild });
export type VersionBuild = z.infer<typeof VersionBuild>;

export const CatalogEntry = z.strictObject({ project: ProjectId, name: Name, version: VersionNumber, hash: DocHash, runnable: z.boolean(), doc: WorkflowDocument });
export type CatalogEntry = z.infer<typeof CatalogEntry>;

/** One result as the Registry keeps it (ADR-0064): `id` rises with each record in the Registry; `version` is the one it was recorded against. */
export const RecordedResult = z.strictObject({
  id: z.number().int().min(1),
  project: ProjectId,
  version: VersionNumber,
  harness: DocHash,
  ran: ResultRan.exactOptional(),
  context: z.record(z.string(), z.string()).exactOptional(),
  task: ResultTask,
  trials: z.number().int().min(1),
  successes: z.number().int().min(0),
  cost: ResultCost.exactOptional(),
  note: Note.exactOptional(),
  link: z.string().min(1).exactOptional(),
  at: Instant,
  by: z.string().min(1),
  /** Set once it is withdrawn: when, by whom and why. A summary does not count it. */
  withdrawn: z.strictObject({ at: Instant, by: z.string().min(1), reason: z.string().min(1) }).exactOptional(),
});
export type RecordedResult = z.infer<typeof RecordedResult>;

/** A cost total and the trials it covers: only results that reported that cost count. */
const CostTotal = z.strictObject({ total: z.number().min(0), trials: z.number().int().min(1) });
/** What every result of one task (or all of them) adds up to. `low` and `high`: the 95% Wilson interval of `rate`. */
export const ResultTotals = z.strictObject({
  records: z.number().int().min(1),
  trials: z.number().int().min(1),
  successes: z.number().int().min(0),
  rate: z.number().min(0).max(1),
  low: z.number().min(0).max(1),
  high: z.number().min(0).max(1),
  tokens: CostTotal.exactOptional(),
  usd: CostTotal.exactOptional(),
});
export type ResultTotals = z.infer<typeof ResultTotals>;
/**
 * A version's results per task, in task order, and over all of them (`all` is absent when there are
 * none); withdrawn results are not counted. With `by`, each task row is one value of that context
 * key (`group`; absent for results that do not say it). `installed`: how many counted results ran
 * an installed harness rather than the version's own build, so a reader can tell what it mixes.
 */
export const ResultSummary = z.strictObject({
  project: ProjectId,
  version: VersionNumber,
  harness: DocHash,
  by: z.string().min(1).exactOptional(),
  tasks: z.array(z.strictObject({ task: ResultTask, group: z.string().exactOptional(), installed: z.number().int().min(0), ...ResultTotals.shape })).max(REGISTRY_LIMITS.results),
  all: ResultTotals.exactOptional(),
});
export type ResultSummary = z.infer<typeof ResultSummary>;

/** The z value of a two-sided 95% interval. */
const Z95 = 1.959963984540054;
/**
 * The 95% Wilson score interval of `successes` out of `trials` (Wilson 1927): unlike the normal
 * approximation it stays inside [0, 1] and is honest at 0 or all successes and with few trials.
 * One function for every client (ADR-0064), so a rate reads the same everywhere.
 */
export function successInterval(successes: number, trials: number): { rate: number; low: number; high: number } {
  if (!Number.isInteger(trials) || trials < 1 || !Number.isInteger(successes) || successes < 0 || successes > trials) throw new RangeError(`An interval needs whole trials ≥ 1 and successes between 0 and trials; it got ${String(successes)} of ${String(trials)}.`);
  const p = successes / trials;
  const z2 = Z95 * Z95;
  const centre = (p + z2 / (2 * trials)) / (1 + z2 / trials);
  const half = (Z95 / (1 + z2 / trials)) * Math.sqrt((p * (1 - p)) / trials + z2 / (4 * trials * trials));
  // at 0 or all successes the bound is exact; rounding must not push it past
  return { rate: p, low: successes === 0 ? 0 : Math.max(0, centre - half), high: successes === trials ? 1 : Math.min(1, centre + half) };
}

/** A page of a list. `next` is the cursor of the page after it (pass it as `after` or `before`); no `next`, no more. */
const pageOf = <T extends z.ZodType, C extends z.ZodType>(item: T, cursor: C) => z.strictObject({ items: z.array(item).max(REGISTRY_LIMITS.page), next: cursor.optional() });

/* ─────────── events: past tense, one stream, seq with no gaps ─────────── */

const EventBase = { id: z.string().min(1), v: z.literal(1), at: Instant, stream: z.literal(REGISTRY_STREAM), seq: z.number().int().min(1), causation: z.string().optional() };
const ev = <T extends string, B extends z.ZodRawShape>(type: T, body: B) => z.strictObject({ ...EventBase, type: z.literal(type), body: z.strictObject({ project: ProjectId, revision: Revision, ...body }) });

export const RegistryEvent = z.discriminatedUnion('type', [
  ev('ProjectCreated', { name: Name, version: VersionNumber, hash: DocHash }),
  ev('ProjectImported', { name: Name, versions: z.number().int().min(1), latest: VersionNumber, hash: DocHash }),
  ev('DraftSaved', { hash: DocHash }),
  /** `republishOf`: the version it publishes again, unchanged (`version.republish`). */
  /** `parent`, `branch` (ADR-0065): where it came from and the branch it is on. */
  ev('VersionPublished', { version: VersionNumber, hash: DocHash, runnable: z.boolean(), republishOf: VersionNumber.optional(), parent: VersionNumber.exactOptional(), branch: BranchName.exactOptional(), proposal: ProposalName.exactOptional() }),
  ev('DraftReset', { version: VersionNumber, hash: DocHash, branch: BranchName.exactOptional() }),
  ev('ProjectRenamed', { name: Name }),
  /** ADR-0066: the list of parts the project protects from agents, as set. */
  ev('ProjectProtected', { parts: ProtectedParts }),
  ev('ProjectDeleted', {}),
  /**
   * ADR-0064: a result was recorded, or withdrawn, under the harness pin `harness`. Not a change to
   * the design: `revision` is the project's, unmoved, so a tab holding it reads nothing again but
   * that pin's results.
   */
  /** ADR-0067: a proposal's own changes. `revision` is the project's, unmoved; `proposalRevision` the proposal's after the change. */
  ev('ProposalOpened', { proposal: ProposalName, proposalRevision: Revision, version: VersionNumber, branch: BranchName, via: Via.exactOptional() }),
  ev('ProposalSaved', { proposal: ProposalName, proposalRevision: Revision, hash: DocHash }),
  ev('ProposalClosed', { proposal: ProposalName, proposalRevision: Revision }),
  ev('ResultRecorded', { version: VersionNumber, harness: DocHash, result: z.number().int().min(1) }),
  ev('ResultWithdrawn', { version: VersionNumber, harness: DocHash, result: z.number().int().min(1) }),
  // open (ADR-0055): every reader reads it with `readEvent`, which skips a type it does not know, so a minor may add one
]).meta({ open: true });
export type RegistryEvent = z.infer<typeof RegistryEvent>;
export type RegistryEventType = RegistryEvent['type'];

/** What each request answers when it succeeds; a client proves the answer with it (R4). */
export const RegistryAnswers = {
  'project.create': ProjectSummary,
  'draft.save': ProjectSummary,
  'version.publish': VersionSummary,
  'version.republish': VersionSummary,
  'draft.reset': ProjectSummary,
  'project.rename': ProjectSummary,
  /** `absent`: the parts the draft does not hold now (kept, so a part can be reserved; named, so a typo shows). */
  'project.protect': z.strictObject({ project: ProjectSummary, absent: ProtectedParts }),
  'project.delete': z.strictObject({ project: ProjectId, revision: Revision }),
  'project.import': ProjectSummary,
  /** `made`: whether this request made it (false: a project was there already, and this is the first live one). */
  'project.starter': z.strictObject({ made: z.boolean(), project: ProjectSummary }),
  'project.list': pageOf(ProjectSummary, ProjectId),
  'project.get': ProjectSummary,
  'draft.get': Draft,
  'version.list': pageOf(VersionSummary, VersionNumber),
  'version.get': PublishedVersion,
  'version.plan': VersionPlan,
  'version.build': VersionBuild,
  'catalog.list': pageOf(CatalogEntry, ProjectId),
  'result.record': RecordedResult,
  'result.withdraw': RecordedResult,
  'result.list': pageOf(RecordedResult, z.number().int().min(1)),
  'result.summary': ResultSummary,
  'proposal.open': ProposalSummary,
  'proposal.save': ProposalSummary,
  'proposal.publish': VersionSummary,
  'proposal.close': z.strictObject({ project: ProjectId, proposal: ProposalName }),
  'proposal.list': z.strictObject({ items: z.array(ProposalSummary).max(REGISTRY_LIMITS.proposals) }),
  'proposal.get': Proposal,
  /** `head`: the newest seq the Registry holds (0 when it holds none), where a reader of what comes next starts; an older Registry leaves it out. */
  /** Strict: a page holding a type this reader does not know fails here. Read pages with `readRegistryEvents`, which skips it (ADR-0055). */
  'events.read': z.strictObject({ items: z.array(RegistryEvent).max(REGISTRY_LIMITS.page), last: z.number().int().min(0), head: z.number().int().min(0).optional() }),
} as const satisfies Record<RegistryCommandType | RegistryQueryType, z.ZodType>;

export type RegistryRequestType = RegistryCommandType | RegistryQueryType;

/** One item of an `events.read` page as a reader holds it: a known event, or one a newer Registry added, skipped with its place kept. */
export type RegistryEventItem = RegistryEvent | (SkippedEvent & { seq: number });
const EventsPage = z.looseObject({ items: z.array(z.unknown()), last: z.number().int().min(0), head: z.number().int().min(0).optional() });
const Seq = z.looseObject({ seq: z.number().int().min(1) });
/**
 * Read an `events.read` answer tolerantly (ADR-0055): `RegistryEvent` is an open union, so an item
 * of a type this reader does not know is kept as skipped, with its seq, never a reason to refuse the
 * page. Every reader of the Registry's events reads them here.
 */
export function readRegistryEvents(answer: unknown): Result<{ items: RegistryEventItem[]; last: number; head?: number }> {
  const page = readAnswer(EventsPage, answer);
  if (!page.ok) return page;
  const items: RegistryEventItem[] = [];
  for (const raw of page.value.items) {
    const e = readEvent(RegistryEvent, raw);
    if (!e.ok) return fail('invalid', `An event of the page: ${e.error.message}`);
    if (!('unknownType' in e.value)) {
      items.push(e.value);
      continue;
    }
    const seq = Seq.safeParse(raw);
    if (!seq.success) return fail('invalid', `An event of type "${e.value.unknownType}" has no seq.`);
    items.push({ unknownType: e.value.unknownType, seq: seq.data.seq });
  }
  return ok({ items, last: page.value.last, ...(page.value.head === undefined ? {} : { head: page.value.head }) });
}
export type RegistryAnswer<T extends RegistryRequestType> = z.infer<(typeof RegistryAnswers)[T]>;

export const isRegistryCommand = (type: string): type is RegistryCommandType => Object.hasOwn(RegistryCommands, type);
export const isRegistryQuery = (type: string): type is RegistryQueryType => Object.hasOwn(RegistryQueries, type);
