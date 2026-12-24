/**
 * The Compiler service (docs/compiler-spec.md): a workflow document to the run plan the engine runs
 * and the harness a repository is dressed with, and the plan to dress or undress a repository. It
 * keeps nothing, reads no clock and draws no randomness: the same request, compiler and kit always
 * give the same answer (K7). Clients reach it only through the `compiler/1.0` contract (ADR-0003),
 * here as one call, `handle(request)`, that the Gateway mounts.
 *
 * Every request is proven before anything reads it (R4): the envelope, then the body by the schema of
 * its type, then its bounds. Every answer is proven by the contract it will be read with before it
 * leaves, so a client never gets one it would refuse.
 */
import {
  COMPILER_CONTRACT,
  COMPILER_SERVICE,
  DRESS_BASE_DIRS,
  DRESS_STATE_PATHS,
  CompilerAnswers,
  CompilerQueries,
  RequestEnvelope,
  check,
  checkRunPlan,
  fail,
  isCompilerQuery,
  issuesText,
  ok,
  readiness,
  welcome,
  type HarnessBuild,
  type CompilerAnswer,
  type CompilerQueryType,
  type Effect,
  type Hello,
  type HelloAnswer,
  type HarnessFile,
  type NotCompiled,
  type PlanCompiled,
  type Readiness,
  type RepoSnapshot,
  type Result,
  type DressOptions as DressOptionsBody,
  type WorkflowDocument,
} from '@flowbench/contracts';
import { COMPILER_VERSION, compile, declaredHooks, freshPlumbing, meaningHash, harnessTargets, planDress, planUndress, runPlan, sha256Hex, splitBuild, treeHash } from '@flowbench/core';
import type { DressPlan, FileEntry, FileTree, KitFiles, TargetSnapshot } from '@flowbench/schema';
import type { z } from 'zod';
import { buildBeyondBounds, docBeyondBounds, snapshotBeyondBounds } from './bounds.js';
import { effectsOf, readsOf, recoverLock, stateOf, targetOf } from './dress.js';
import { problemsOf } from './problems.js';

/** The compiler core's functions the service calls: `@flowbench/core`'s own, unless a test passes others to prove the service's faults. */
export interface Core {
  compile: typeof compile;
  runPlan: typeof runPlan;
  planDress: typeof planDress;
  planUndress: typeof planUndress;
}

const CORE: Core = { compile, runPlan, planDress, planUndress };

export interface CompilerOptions {
  /** The runtime kit every harness carries (`@flowbench/kit`'s `KIT`), proven by `openCompiler`. */
  kit: KitFiles;
  /** Every failure that is not the caller's: the compiler broke its own contract. Required, so none is lost. */
  onError: (error: Error) => void;
  /** The service's own version, for readiness (the package version). */
  version: string;
  /** The core to call; `@flowbench/core` when left out. */
  core?: Core;
}

/** Something the compiler relies on did not hold (an answer its own contract refuses): loud and named (R6). */
export class CompilerFault extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CompilerFault';
  }
}

type Body<T extends CompilerQueryType> = z.infer<(typeof CompilerQueries)[T]>;

/** A dress or undress planned, before the contract proves it. */
type Planned = Omit<CompilerAnswer<'undress.plan'>, 'lock'> & { lock: DressPlan['lock'] };

/** A document compiled to its harness, or why it does not compile. */
type Built = { ok: true; tree: FileTree; source: string; targets: string[]; warnings: ReturnType<typeof problemsOf> } | { ok: false; not: NotCompiled };

const sha = (hex: string): string => `sha256:${hex}`;

/** The installable harness's own hash (compiler-spec §2): over its file tree's hash, under its own name, so it never equals a pin. */
export const installableHash = (treeHex: string): string => sha256Hex(`flowbench.installable/v1\n${treeHex}`);

/** Which harness a document compiles to: the one a run dresses (under the pin), or the installable one (compiler-spec §2). */
type Form = 'run' | 'installable';

export class Compiler {
  /** The compiler and kit that judge every request, as answers name them. */
  readonly name: string;

  private readonly core: Core;
  private readonly kitPaths: ReadonlySet<string>;

  constructor(private readonly o: CompilerOptions) {
    this.core = o.core ?? CORE;
    this.name = `@flowbench/core ${COMPILER_VERSION} · kit ${o.kit.version}`;
    this.kitPaths = new Set(Object.keys(o.kit.files));
  }

  /** The hello every client sends first: the same major is accepted (ADR-0003). */
  hello(h: Hello): HelloAnswer {
    return welcome(h, COMPILER_CONTRACT);
  }

  /** `/readyz`: the Compiler keeps nothing and calls nothing, so it is ready once it has started with a proven kit. */
  ready(): Result<Readiness> {
    return readiness(COMPILER_SERVICE, this.o.version, [{ name: 'kit', ok: true }], [COMPILER_CONTRACT]);
  }

  /** One request. The answer is the contract's answer for its type (`CompilerAnswers`), or a ServiceError that says what is wrong. */
  handle(raw: unknown): Result<unknown> {
    try {
      return this.dispatch(raw);
    } catch (e) {
      const error = e instanceof Error ? e : new Error(String(e));
      this.o.onError(error);
      return fail('unavailable', `The compiler failed on this request: ${error.message} This is a fault in the compiler, not in the request; it has been reported.`);
    }
  }

  /**
   * The run plan of `doc` and the hash of the harness it runs with: what the Registry keeps with a
   * version (its Definitions port, `definitionsOf`). Proven by the contract before it is answered.
   */
  plan(doc: WorkflowDocument, targets?: readonly string[]): CompilerAnswer<'plan.compile'> {
    const built = this.build(doc, targets);
    if (!built.ok) return built.not;
    const planned = this.core.runPlan(doc, targets === undefined ? {} : { targets: [...targets] });
    if (!planned.ok) throw new CompilerFault(`${doc.root}: the harness compiled but the run plan did not (${String(planned.diagnostics.length)} findings).`);
    const proven = checkRunPlan(planned.plan, doc.root);
    if (!proven.ok) throw new CompilerFault(`the run plan it made does not hold: ${proven.error.message}`);
    const answer: PlanCompiled = { runnable: true, compiler: this.name, source: sha(built.source), harness: this.pinOf(built.tree), root: doc.root, plan: proven.value, build: { source: sha(built.source), files: filesOf(built.tree) }, warnings: built.warnings };
    return answer;
  }

  private dispatch(raw: unknown): Result<unknown> {
    const env = RequestEnvelope.safeParse(raw);
    if (!env.success) return fail('invalid', `The request is not a FlowBench request: ${issuesText(env.error.issues)}.`);
    const r = env.data;
    if (!isCompilerQuery(r.type)) return fail('invalid', `The Compiler does not know the request "${r.type}". It knows ${Object.keys(CompilerQueries).join(', ')}.`);
    if (r.v !== 1) return fail('incompatible', `"${r.type}" is version 1 in ${COMPILER_CONTRACT}; this request is version ${String(r.v)}. Update the older one.`);
    const Q = CompilerQueries;
    const doc = (b: { doc: WorkflowDocument }): string | undefined => docBeyondBounds(b.doc);
    const repo = (b: { repo: RepoSnapshot }): string | undefined => snapshotBeyondBounds(b.repo);
    const pin = (b: { doc: WorkflowDocument; build?: HarnessBuild | undefined }): string | undefined => doc(b) ?? (b.build === undefined ? undefined : buildBeyondBounds(b.build));
    switch (r.type) {
      case 'plan.compile':
        return this.query(r.type, Q[r.type], r.body, doc, (b) => ok(this.plan(b.doc, b.targets)));
      case 'harness.compile':
        return this.query(r.type, Q[r.type], r.body, doc, (b) => ok(this.harness(b)));
      case 'dress.reads':
        return this.query(r.type, Q[r.type], r.body, pin, (b) => this.reads(b));
      case 'dress.plan':
        return this.query(r.type, Q[r.type], r.body, (b) => pin(b) ?? repo(b), (b) => this.dress(b));
      case 'install.reads':
        return this.query(r.type, Q[r.type], r.body, pin, (b) => this.reads(b, 'installable'));
      case 'install.plan':
        return this.query(r.type, Q[r.type], r.body, (b) => pin(b) ?? repo(b), (b) => this.install(b));
      case 'undress.plan':
        return this.query(r.type, Q[r.type], r.body, repo, (b) => this.undress(b.repo, b.options));
    }
  }

  /**
   * Prove the body by its schema, then its bounds (K1, K4); answer; and prove the answer by the
   * contract it will be read with (R4). An answer the contract refuses is the compiler's fault.
   */
  private query<S extends z.ZodType>(type: CompilerQueryType, schema: S, body: unknown, beyond: (b: z.infer<S>) => string | undefined, answer: (b: z.infer<S>) => Result<unknown>): Result<unknown> {
    const parsed = check(schema, body);
    if (!parsed.ok) return parsed;
    const why = beyond(parsed.value);
    if (why !== undefined) return fail('invalid', `${why} Make it smaller.`);
    const out = answer(parsed.value);
    if (!out.ok) return out;
    const proven = CompilerAnswers[type].safeParse(out.value);
    if (!proven.success) throw new CompilerFault(`its answer to ${type} breaks ${COMPILER_CONTRACT}: ${issuesText(proven.error.issues)}`);
    return ok(proven.data);
  }

  /**
   * Compile `doc` to its harness, or say why it does not compile. Every query compiles here, the same
   * way: the harness is a pure function of the document, the compiler and its kit, so the hash a
   * version is published with (`plan.compile`), the one shown (`harness.compile`) and the one a run's
   * dress is checked against (`dress.reads`, `dress.plan`) are one hash. Nothing a run picks (its
   * bindings, settings, repository) is an input. It is the harness an engine run dresses: every tool
   * server through ACP, none in `.mcp.json` (ADR-0047).
   */
  private build(doc: WorkflowDocument, targets: readonly string[] | undefined, form: Form = 'run', way?: 'skill'): Built {
    // the installable harness (compiler-spec §2): its tool servers in .mcp.json, so its own hash
    const servers = form === 'installable' ? 'harness' : 'engine';
    const r = this.core.compile(doc, { kit: this.o.kit, compilerVersion: COMPILER_VERSION, servers, ...(targets === undefined ? {} : { targets: [...targets] }), ...(form === 'installable' && way !== undefined ? { wayOfWorking: way } : {}) });
    const problems = problemsOf(r.diagnostics);
    if (!r.ok || r.tree === undefined) {
      const [first, ...rest] = problems;
      if (first === undefined) throw new CompilerFault(`${doc.root}: it refused the document with no finding to say why.`);
      return { ok: false, not: { runnable: false, compiler: this.name, problems: [first, ...rest] } };
    }
    return { ok: true, tree: r.tree, source: r.tree.sourceHash, targets: harnessTargets(r.tree), warnings: problems };
  }

  /**
   * A version's pin (ADR-0058 item 2): the hash of the harness's intent tree, what the workflow
   * itself compiles to. Plumbing (the kit, version stamps, the lock) is left out, so a compiler or kit
   * release that changes only plumbing keeps every pin.
   */
  private pinOf(tree: FileTree): string {
    return sha(splitBuild(tree, this.kitPaths).intent.hash);
  }

  private harness(b: Body<'harness.compile'>): CompilerAnswer<'harness.compile'> {
    const built = this.build(b.doc, b.targets);
    if (!built.ok) return built.not;
    return { runnable: true, compiler: this.name, source: sha(built.source), harness: this.pinOf(built.tree), targets: built.targets, files: filesOf(built.tree), warnings: built.warnings };
  }

  /**
   * The harness a dress lays (`tree`); or the answer when the document does not compile (`not`); or a
   * refusal when it is not the harness the caller pinned. With the version's `build` (ADR-0058), that
   * build is the harness once it hashes to the pin, and nothing is compiled. Without it, the document
   * is compiled and its intent must hash to the pin.
   */
  private pinned(b: { doc: WorkflowDocument; targets?: string[] | undefined; harness: string; build?: HarnessBuild | undefined; wayOfWorking?: 'skill' | undefined }, form: Form = 'run'): Result<{ tree: FileTree } | { not: NotCompiled }> {
    let tree: FileTree;
    if (b.build !== undefined) {
      const kept = treeOf(b.build);
      if (!kept.ok) return kept;
      const made = this.pinOf(kept.value);
      if (made !== b.harness) return fail('refused', `The build given hashes to ${made}, not to the version's pin ${b.harness}: it is not that version's build.`, { expected: b.harness, actual: made, compiler: this.name });
      // ADR-0058 item 2: the build's intent, with the plumbing of the platform that runs it today; laying
      // it must never change what the workflow says (its hooks compared by meaning, however wired)
      tree = freshPlumbing(kept.value, { kit: this.o.kit, compilerVersion: COMPILER_VERSION });
      if (meaningHash(splitBuild(tree, this.kitPaths).intent.files) !== meaningHash(splitBuild(kept.value, this.kitPaths).intent.files))
        throw new CompilerFault(`laying today's plumbing changed what the build pinned ${b.harness} says`);
    } else {
      const built = this.build(b.doc, b.targets);
      if (!built.ok) return ok({ not: built.not });
      const made = this.pinOf(built.tree);
      if (made !== b.harness)
        return fail('refused', `This compiler makes different workflow files for the document (${made}) than the version was published with (${b.harness}): the compiler changed what the workflow compiles to since then. Publish the version again, or dress with the compiler it was published with.`, { expected: b.harness, actual: made, compiler: this.name });
      tree = built.tree;
    }
    if (form === 'run') return ok({ tree });
    // the pin proves the version; what is installed is the other form, with its own hash, never compared with the pin
    // ADR-0068: the suggested way of working is chosen at install, so it never moves the pin
    const installable = this.build(b.doc, b.targets, 'installable', b.wayOfWorking);
    if (!installable.ok) return ok({ not: installable.not });
    return ok({ tree: installable.tree });
  }

  private reads(b: Body<'dress.reads'> | Body<'install.reads'>, form: Form = 'run'): Result<unknown> {
    const tree = this.pinned(b, form);
    if (!tree.ok) return tree;
    if ('not' in tree.value) return ok(tree.value.not);
    const state = stateOf(b.locks);
    if (!state.ok) return state;
    return ok({ runnable: true, compiler: this.name, files: readsOf(tree.value.tree, recoverLock(state.value)), locks: [...DRESS_STATE_PATHS], baseDirs: [...DRESS_BASE_DIRS] });
  }

  private dress(b: Body<'dress.plan'>): Result<unknown> {
    const tree = this.pinned(b);
    if (!tree.ok) return tree;
    if ('not' in tree.value) return ok(tree.value.not);
    const harness = tree.value.tree;
    const planned = this.planned(b.repo, (target) => this.core.planDress(harness, target, optionsOf(b.options)), harness);
    if (!planned.ok) return planned;
    // ADR-0058: whose hooks the build declares, so the engine admits those steps only where hooks run
    const hooked = declaredHooks(harness.files);
    return ok({ runnable: true, ...planned.value, ...(hooked.length ? { hooked } : {}) });
  }

  /**
   * Part 2b: the installable harness planned on a repository, `installed` written into its lock. A
   * lock that names another project's or workflow's installed harness blocks it (bug n: two
   * projects with one name are two harnesses).
   */
  private install(b: Body<'install.plan'>): Result<unknown> {
    const tree = this.pinned(b, 'installable');
    if (!tree.ok) return tree;
    if ('not' in tree.value) return ok(tree.value.not);
    const harness = tree.value.tree;
    const state = stateOf(b.repo.locks);
    if (!state.ok) return state;
    const theirs = state.value.found?.lock.installed;
    const mine = b.installed;
    const other = theirs !== undefined && (theirs.project !== mine.project || theirs.workflow !== mine.workflow) ? theirs : undefined;
    const planned = this.planned(
      b.repo,
      (target) => {
        const p = this.core.planDress(harness, target, optionsOf(b.options));
        const blockers = other === undefined ? p.blockers : [...p.blockers, `This branch holds the installed harness of another workflow (project ${other.project}, workflow ${other.workflow}, v${String(other.version)}), even if it has the same name. Install on a branch without it.`];
        // its own hash: the installable harness never shares one with the pin, even where its files are the same (compiler-spec §2)
        const hash = installableHash(p.harness.hash);
        return { ...p, harness: { ...p.harness, hash }, blockers, lock: { ...p.lock, harness: { ...p.lock.harness, hash }, installed: { ...mine } } };
      },
      harness,
    );
    if (!planned.ok) return planned;
    return ok({ runnable: true, ...planned.value });
  }

  private undress(repo: RepoSnapshot, options: DressOptionsBody): Result<unknown> {
    return this.planned(repo, (target) => this.core.planUndress(target, optionsOf(options)), undefined);
  }

  /**
   * Plan from the lock the repository holds plus what a stopped dress meant to record; write from the
   * repository as it is (its real lock decides whether the lock is written, and which bytes a base
   * copy keeps). `previous` is the harness the real lock names.
   */
  private planned(repo: RepoSnapshot, plan: (target: TargetSnapshot) => DressPlan, harness: FileTree | undefined): Result<Planned> {
    const state = stateOf(repo.locks);
    if (!state.ok) return state;
    const found = state.value.found;
    const real = targetOf(repo, found?.lock, found?.path);
    const p = plan(targetOf(repo, recoverLock(state.value), found?.path));
    const answer = this.answerOf(p, effectsOf(p, repo, real, harness));
    const previous = found === undefined ? undefined : { name: found.lock.harness.name, version: found.lock.harness.version, hash: found.lock.harness.hash };
    const { previous: _planned, ...rest } = answer;
    return ok({ ...rest, ...(previous === undefined ? {} : { previous }) });
  }

  private answerOf(plan: DressPlan, effects: Effect[]): Planned {
    return {
      compiler: this.name,
      harness: plan.harness,
      ...(plan.previous === undefined ? {} : { previous: plan.previous }),
      steps: plan.steps,
      summary: plan.summary,
      blockers: plan.blockers,
      lock: plan.lock,
      ...(plan.needs === undefined ? {} : { needs: plan.needs }),
      effects,
      noop: plan.blockers.length === 0 && effects.length === 0,
    };
  }
}

/** A harness's files as the contract carries them: no origins (`origins.json` holds those). */
function filesOf(tree: FileTree): HarnessFile[] {
  return tree.files.map((f) => ({ path: f.path, ...(f.target === undefined ? {} : { target: f.target }), policy: f.policy, executable: f.executable, sha256: f.sha256, content: f.content }));
}

/** A kept build as the tree a dress plans from; a file whose content is not its hash is refused. */
function treeOf(b: HarnessBuild): Result<FileTree> {
  const files: FileEntry[] = [];
  for (const f of [...b.files].sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0))) {
    if (sha256Hex(f.content) !== f.sha256) return fail('invalid', `The build's file ${f.path} does not hash to the sha256 it names.`);
    files.push({ path: f.path, ...(f.target === undefined ? {} : { target: f.target }), content: f.content, executable: f.executable, policy: f.policy, lines: [], sources: [], sha256: f.sha256 });
  }
  return ok({ files, hash: treeHash(files), sourceHash: b.source.slice('sha256:'.length) });
}

function optionsOf(o: DressOptionsBody): { force?: boolean; allowDirty?: boolean; noGit?: boolean; set?: Record<string, string> } {
  return { ...(o.force === undefined ? {} : { force: o.force }), ...(o.allowDirty === undefined ? {} : { allowDirty: o.allowDirty }), ...(o.noGit === undefined ? {} : { noGit: o.noGit }), ...(o.set === undefined ? {} : { set: { ...o.set } }) };
}
