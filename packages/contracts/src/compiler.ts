/**
 * The Compiler contract, `compiler/1.0` (docs/compiler-spec.md): what every client and service may
 * ask the Compiler, and what it answers. The Compiler turns a workflow document into the run plan the
 * engine runs and the harness a repository is dressed with, and plans how to dress (or undress) a
 * repository from a snapshot of it. It keeps nothing: every answer is a function of the request, the
 * compiler's version and its kit's version, so the same request always gets the same answer.
 *
 * Every request is a query (it changes nothing), so none needs an idempotency key. Every body is
 * proven at the boundary (R4), and every answer can be proven by the client with `CompilerAnswers`.
 */
import { z } from 'zod';
import { DocHash, WorkflowDocument } from './registry.js';
import { RunPlanSchema } from './runplan.js';
import { VERSIONS } from './versions.gen.js';

/** The contract this file defines (ADR-0003: a minor only adds, a major breaks). */
// The version is worked out from changes/compiler/ (one file per change, ADR-0055 item 7); that folder is its history.
export const COMPILER_CONTRACT = VERSIONS.compiler;
/** The service name in a hello. */
export const COMPILER_SERVICE = 'compiler';

/**
 * The bounds the Compiler is proven against (rule R5; each is an assumption, K1–K5, in
 * docs/assumptions.md). Reaching one is a refusal that names it, never a silent cut.
 */
export const COMPILER_LIMITS = {
  /** K1: a workflow document, as JSON text in UTF-8 (the Registry's bound, G1). */
  docBytes: 4 * 1024 * 1024,
  /** K1: how deep a workflow document's JSON may nest. */
  docDepth: 64,
  /** K2: targets one request may name. */
  targets: 8,
  /** K3: problems one answer carries; past it, the first ones and a count of the rest. */
  problems: 200,
  /** K4: files in a repository snapshot (its files, base copies and locks together). */
  snapshotFiles: 20_000,
  /** K4: bytes of text in a repository snapshot, all files together. */
  snapshotBytes: 64 * 1024 * 1024,
  /** K4: a path, in characters. */
  pathChars: 1024,
  /** K5: a dress option value (`set`), in characters, and how many there may be. */
  setChars: 4096,
  setValues: 200,
} as const;

/**
 * Where a dressed repository keeps its lock (the current place first, then kit 0.3's), and where it
 * keeps base copies (the current place, kit 0.3's, and the one before kit 0.2). They are part of
 * the dressed-repository format the Compiler and every applier share; a test in @flowbench/compiler
 * keeps them equal to the compiler's own constants.
 */
export const DRESS_LOCK_PATHS = ['.flowbench/lock.json', '.claude/flowbench.lock.json'] as const;
/**
 * Where a dress writes its intent first (the lock it is about to write) and removes it last: a dress
 * that stops part way leaves it, and the next plan reads it to finish what that dress began (D6).
 */
export const DRESS_PENDING_PATH = '.flowbench/dress.pending.json';
/** Every file an applier always reads, when it exists: the locks, then the pending intent. */
export const DRESS_STATE_PATHS = [...DRESS_LOCK_PATHS, DRESS_PENDING_PATH] as const;
export const DRESS_BASE_DIRS = ['.flowbench/base/', '.claude/flowbench/base/', '.claude/flowbench.base/'] as const;

/** Whether `s` holds a control character (U+0000–U+001F or U+007F). */
function hasControl(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return true;
  }
  return false;
}

/**
 * A path inside a repository: relative, POSIX, with no `.` or `..` segment, no empty segment, no
 * backslash and no control character (SE4: a path from outside never leaves its place).
 */
export const RepoPath = z
  .string()
  .min(1)
  .max(COMPILER_LIMITS.pathChars)
  .refine((p) => !p.startsWith('/') && !p.includes('\\') && !hasControl(p) && !/^[A-Za-z]:/.test(p) && p.split('/').every((s) => s !== '' && s !== '.' && s !== '..'), 'a path is relative, uses "/", and has no empty, "." or ".." part');
export type RepoPath = z.infer<typeof RepoPath>;

/** A target the harness is compiled for: a lower-case id (`claude`, `codex`, `pi`); the compiler judges which it knows. */
export const TargetName = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/, 'a target is a lower-case id, such as "claude"');
const Targets = z.array(TargetName).min(1).max(COMPILER_LIMITS.targets);

/** One finding of the compiler: the rule, how bad, plain words, and where it points when it points somewhere. */
export const CompilerProblem = z.strictObject({
  rule: z.string().min(1).max(32),
  level: z.enum(['error', 'warning']),
  message: z.string().min(1),
  /** The workflow, then the step, connection or port it names, joined by "." (`main.plan`). */
  where: z.string().min(1).exactOptional(),
  /** A JSON pointer into the document, when the compiler gives one (`/workflows/0/steps/3/agent`). */
  pointer: z.string().exactOptional(),
});
export type CompilerProblem = z.infer<typeof CompilerProblem>;

const Problems = z.array(CompilerProblem).max(COMPILER_LIMITS.problems);

/** The compiler and the kit that judged a request (`@flowbench/core 0.1.0 · kit 0.7.0`). */
const CompilerName = z.string().min(1).max(200);

/** A document that does not compile: at least one error, and every warning with it. */
export const NotCompiled = z.strictObject({ runnable: z.literal(false), compiler: CompilerName, problems: z.tuple([CompilerProblem], CompilerProblem).check(z.maxLength(COMPILER_LIMITS.problems)) });
export type NotCompiled = z.infer<typeof NotCompiled>;

/* ─────────── what a harness is ─────────── */

export const FilePolicy = z.enum(['managed', 'once', 'json-merge', 'md-block', 'lines', 'harness-only']);
export type FilePolicy = z.infer<typeof FilePolicy>;

/** One file of a compiled harness. */
export const HarnessFile = z.strictObject({
  /** Where it is in the harness. */
  path: RepoPath,
  /** Where it lands in a dressed repository; absent for a file only the harness holds. */
  target: RepoPath.exactOptional(),
  policy: FilePolicy,
  executable: z.boolean(),
  /** Lower-case hex SHA-256 of `content`. */
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  /** UTF-8 text, LF line endings. */
  content: z.string(),
});
export type HarnessFile = z.infer<typeof HarnessFile>;

/**
 * A version's build (ADR-0058): the harness its document compiled to when it was published, kept by
 * the Registry under its pin (the hash of its intent files) and dressed as it is, never compiled again.
 * `source` is the document's hash as the compiler read it.
 */
export const HarnessBuild = z.strictObject({ source: DocHash, files: z.array(HarnessFile).min(1) });
export type HarnessBuild = z.infer<typeof HarnessBuild>;

/* ─────────── what a dressed repository holds (the snapshot an applier reads) ─────────── */

/**
 * Whose installed harness a repository holds (part 2b, Install harness): ids, never names, so two
 * projects that share a name never take each other's harness for their own (bug n).
 */
export const Installed = z.strictObject({
  /** The project the version belongs to (its id). */
  project: z.string().min(1).max(64),
  /** The workflow installed (the version's root workflow, by id). */
  workflow: z.string().min(1).max(200),
  version: z.number().int().positive(),
});
export type Installed = z.infer<typeof Installed>;

/**
 * A dressed repository's lock, `flowbench.lock/v1` or `/v2`, as far as every reader relies on it.
 * The rest is kept as written, so comparing it with the next lock compares what the repo holds.
 */
export const DressLock = z.looseObject({
  format: z.enum(['flowbench.lock/v1', 'flowbench.lock/v2']),
  harness: z.looseObject({ name: z.string(), version: z.string(), hash: z.string(), sourceHash: z.string(), compilerVersion: z.string(), kitVersion: z.string() }),
  targets: z.array(z.string()).exactOptional(),
  files: z.array(z.looseObject({ path: RepoPath, sha256: z.string(), policy: z.enum(['managed', 'once']), owner: z.string().exactOptional() })),
  merges: z
    .array(
      z.discriminatedUnion('policy', [
        z.looseObject({ path: RepoPath, policy: z.literal('json-merge'), owner: z.string(), added: z.array(z.looseObject({ pointer: z.string(), value: z.unknown() })), created: z.boolean() }),
        z.looseObject({ path: RepoPath, policy: z.literal('md-block'), owner: z.string(), block: z.string(), sha256: z.string(), created: z.boolean() }),
      ]),
    )
    .exactOptional(),
  settings: z.looseObject({ path: RepoPath, added: z.array(z.looseObject({ pointer: z.string(), value: z.unknown() })), created: z.boolean() }).exactOptional(),
  claudeMd: z.looseObject({ path: RepoPath, block: z.string(), sha256: z.string(), created: z.boolean() }).exactOptional(),
  gitignore: z.looseObject({ added: z.array(z.string()), created: z.boolean() }),
  gitattributes: z.looseObject({ added: z.array(z.string()), created: z.boolean() }).exactOptional(),
  /** An installed harness only (part 2b): whose it is. A run's dress never writes it. */
  installed: Installed.exactOptional(),
});
export type DressLock = z.infer<typeof DressLock>;

/**
 * What an applier read from a repository, as text. Only the paths `dress.reads` names, every file
 * of `DRESS_STATE_PATHS` that exists, and every file under a folder of `DRESS_BASE_DIRS`.
 */
export const RepoSnapshot = z.strictObject({
  /** The lock files that exist, and the pending intent when there is one, as written. */
  locks: z.array(z.strictObject({ path: z.enum(DRESS_STATE_PATHS), text: z.string() })).max(DRESS_STATE_PATHS.length),
  /** Path → text, for each path read that exists (a missing path is left out). */
  files: z.record(RepoPath, z.string()),
  /** Every file under a base-copy folder: the folder, and the file's path inside it. */
  base: z.array(z.strictObject({ dir: z.enum(DRESS_BASE_DIRS), path: RepoPath, text: z.string() })),
  git: z.strictObject({ isRepo: z.boolean(), dirtyPaths: z.array(RepoPath) }),
});
export type RepoSnapshot = z.infer<typeof RepoSnapshot>;

export const DressOptions = z.strictObject({
  /** Overwrite a conflict, keeping the old file as `<path>.bak`. */
  force: z.boolean().exactOptional(),
  /** Dress even when the working tree has changes. */
  allowDirty: z.boolean().exactOptional(),
  /** The folder is not a git repository, and that is meant. */
  noGit: z.boolean().exactOptional(),
  /** Repository settings written only when `.flowbench/config.env` is made (`use_tracker=jira`). */
  set: z
    .record(z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/), z.string().max(COMPILER_LIMITS.setChars))
    .refine((r) => Object.keys(r).length <= COMPILER_LIMITS.setValues, `at most ${String(COMPILER_LIMITS.setValues)} settings`)
    .exactOptional(),
});
export type DressOptions = z.infer<typeof DressOptions>;

/* ─────────── what a dress does ─────────── */

export const DressAction = z.enum(['create', 'update', 'skip', 'merge', 'conflict', 'keep', 'delete', 'orphan', 'backup']);
export type DressAction = z.infer<typeof DressAction>;

export const DressStep = z.strictObject({
  path: RepoPath,
  action: DressAction,
  policy: FilePolicy,
  /** Plain words: why. */
  reason: z.string(),
  content: z.string().exactOptional(),
  executable: z.boolean().exactOptional(),
});
export type DressStep = z.infer<typeof DressStep>;

/**
 * One change an applier makes to the repository, in the order given. `mode`: `exec` (0755) or
 * `plain` (0644) set the file's mode; `keep` keeps the mode a file already has (0644 for a new one).
 * After a `remove` or `removeTree`, the applier also removes the folders it left empty, up to the
 * repository's root. A write is whole or not at all (write a temporary file, then rename).
 */
export const Effect = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('write'), path: RepoPath, content: z.string(), mode: z.enum(['exec', 'plain', 'keep']) }),
  z.strictObject({ op: z.literal('remove'), path: RepoPath }),
  z.strictObject({ op: z.literal('removeTree'), path: RepoPath }),
]);
export type Effect = z.infer<typeof Effect>;

const HarnessRef = z.strictObject({ name: z.string(), version: z.string(), hash: z.string() });

/**
 * A dress (or undress) planned. `effects` are the changes in order, the lock last, and are empty
 * when a blocker stops it. `noop`: nothing would change (dressing the same harness again).
 */
export const DressAnswer = z.strictObject({
  compiler: CompilerName,
  harness: HarnessRef,
  previous: HarnessRef.exactOptional(),
  steps: z.array(DressStep),
  summary: z.record(DressAction, z.number().int().min(0)),
  /** Why the whole dress is refused (an unclean tree, another harness, a file that is not JSON). */
  blockers: z.array(z.string()),
  /** The lock the repository holds once the effects are applied (an undress: the one it removes). */
  lock: DressLock,
  needs: z.array(z.strictObject({ need: z.string(), key: z.string(), choices: z.array(z.string()), value: z.string(), optional: z.literal(true).exactOptional() })).exactOptional(),
  effects: z.array(Effect),
  /** The agents whose hooks the harness declares (ADR-0058): the engine admits a step of one only on a harness that runs hooks. */
  hooked: z.array(z.string().min(1).max(100)).max(500).exactOptional(),
  noop: z.boolean(),
});
export type DressAnswer = z.infer<typeof DressAnswer>;

/* ─────────── requests: every one is a query ─────────── */

const Compile = { doc: WorkflowDocument, targets: Targets.exactOptional() };
/** What a dress checks against: the pin, and the version's build when the caller has it (ADR-0058: then nothing is compiled). */
const Pinned = { harness: DocHash, build: HarnessBuild.exactOptional() };
/** ADR-0068: the installable harness may carry the suggested way of working, chosen at install (never part of the document). */
const WayOfWorking = { wayOfWorking: z.literal('skill').exactOptional() };

export const CompilerQueries = {
  /** The run plan a document compiles to, with the hash of the harness it runs with (what the Registry keeps). */
  'plan.compile': z.strictObject(Compile),
  /** The harness a document compiles to, every file with its content. */
  'harness.compile': z.strictObject(Compile),
  /**
   * The paths an applier reads from a repository before `dress.plan`, given the lock files it found
   * there (read every path of `DRESS_STATE_PATHS` first: they are always read).
   */
  'dress.reads': z.strictObject({ ...Compile, ...Pinned, locks: RepoSnapshot.shape.locks }),
  /**
   * How to dress a repository with the harness of `doc`. `harness` pins the harness the caller
   * expects (the one its version was published with); another one is refused, never dressed. With
   * `build`, that build is dressed when it hashes to the pin, and `doc` is not compiled (ADR-0058).
   */
  'dress.plan': z.strictObject({ ...Compile, ...Pinned, repo: RepoSnapshot, options: DressOptions }),
  /**
   * The installable harness (compiler-spec §2, part 2b): the harness for Claude Code used directly,
   * its tool servers in `.mcp.json`. Its own artifact with its own hash, never compared with a pin:
   * `harness` pins the version (the document must still compile to the harness it was published
   * with), then the installable form is compiled. `install.reads` is `dress.reads` for it.
   * `wayOfWorking: "skill"` adds the suggested way of working (ADR-0068), an install-time choice.
   */
  'install.reads': z.strictObject({ ...Compile, ...Pinned, ...WayOfWorking, locks: RepoSnapshot.shape.locks }),
  /**
   * How to install the installable harness on a repository: `dress.plan` for it, with `installed`
   * written into the lock. A repository whose lock is another project's installed harness is a
   * blocker, whatever its name.
   */
  'install.plan': z.strictObject({ ...Compile, ...Pinned, ...WayOfWorking, installed: Installed, repo: RepoSnapshot, options: DressOptions }),
  /** How to take a harness off a repository: every file it wrote, merge it made and line it added. */
  'undress.plan': z.strictObject({ repo: RepoSnapshot, options: DressOptions }),
} as const;
export type CompilerQueryType = keyof typeof CompilerQueries;

/* ─────────── answers ─────────── */

export const PlanCompiled = z.strictObject({
  runnable: z.literal(true),
  compiler: CompilerName,
  /** SHA-256 over the document's canonical form, as the compiler reads it (layout left out). */
  source: DocHash,
  /** The pin: the hash of the harness's intent files (ADR-0058), the same as `harness.compile` answers. */
  harness: DocHash,
  root: z.string().min(1),
  plan: RunPlanSchema,
  /** The build the plan runs with, for the Registry to keep under the pin (ADR-0058). */
  build: HarnessBuild,
  warnings: Problems,
});
export type PlanCompiled = z.infer<typeof PlanCompiled>;

export const HarnessCompiled = z.strictObject({
  runnable: z.literal(true),
  compiler: CompilerName,
  source: DocHash,
  /** The pin: SHA-256 over the harness's intent files (ADR-0058). */
  harness: DocHash,
  targets: z.array(TargetName).min(1),
  files: z.array(HarnessFile),
  warnings: Problems,
});
export type HarnessCompiled = z.infer<typeof HarnessCompiled>;

export const DressReads = z.strictObject({
  compiler: CompilerName,
  /** Paths to read, sorted; each one that exists goes into the snapshot's `files`. */
  files: z.array(RepoPath),
  /** Always read: each of these files that exists (`locks`), and every file under these folders. */
  locks: z.array(z.enum(DRESS_STATE_PATHS)),
  baseDirs: z.array(z.enum(DRESS_BASE_DIRS)),
});
export type DressReads = z.infer<typeof DressReads>;

/** What each request answers when it succeeds; a client proves the answer with it (R4). */
export const CompilerAnswers = {
  'plan.compile': z.discriminatedUnion('runnable', [PlanCompiled, NotCompiled]),
  'harness.compile': z.discriminatedUnion('runnable', [HarnessCompiled, NotCompiled]),
  'dress.reads': z.discriminatedUnion('runnable', [DressReads.extend({ runnable: z.literal(true) }), NotCompiled]),
  'dress.plan': z.discriminatedUnion('runnable', [DressAnswer.extend({ runnable: z.literal(true) }), NotCompiled]),
  'install.reads': z.discriminatedUnion('runnable', [DressReads.extend({ runnable: z.literal(true) }), NotCompiled]),
  'install.plan': z.discriminatedUnion('runnable', [DressAnswer.extend({ runnable: z.literal(true) }), NotCompiled]),
  'undress.plan': DressAnswer,
} as const satisfies Record<CompilerQueryType, z.ZodType>;

export type CompilerAnswer<T extends CompilerQueryType> = z.infer<(typeof CompilerAnswers)[T]>;

export const isCompilerQuery = (type: string): type is CompilerQueryType => Object.hasOwn(CompilerQueries, type);
