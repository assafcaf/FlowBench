/**
 * The harness a run lays over its checkout (ADR-0048, ADR-0056): the Gateway asks the engine what
 * the run's base commit holds, asks the Compiler how to dress it with the version's harness (pinned
 * to the hash the version was published with, so a start proves the harness, finding F3), and
 * hands the engine the changes to apply. The engine needs no compiler; the Compiler keeps nothing;
 * the person's repository is only read, and the harness never enters any history.
 *
 * A base that holds another harness (another workflow, another project) has it taken off first, in
 * the same overlay: the undress's effects, then the dress's. A file of the person's
 * where the harness puts its own is a conflict: the run is refused, naming it, unless the person
 * chose to run on the harness's version for this run (`replace`; theirs stays on their branch).
 */
import { CompilerAnswers, fail, ok, type DressAnswer, type Effect, type Installed, type KeptBuild, type RepoReadAnswer, type RepoSnapshot, type RequestEnvelope, type Result, type StartDress, type WorkflowDocument } from '@flowbench/contracts';
import { fingerprint } from '@flowbench/service-node';
import type { z } from 'zod';
import type { EngineClient } from './engine.js';

/**
 * The Compiler as the Gateway reaches it (`compiler/1.0`): one call, `handle(request)`. A port: the
 * composition root passes the Compiler opened in-process (ADR-0004); the Gateway does not depend
 * on the compiler package (architecture.json). Every answer is proven by the contract (R4).
 */
export interface CompilerPort {
  handle(request: RequestEnvelope): Result<unknown> | Promise<Result<unknown>>;
}

/** Who the Gateway is when it asks the Compiler on a run's behalf. */
const BY = { client: 'gateway' } as const;

/** What a dress needs to know. */
export interface DressAsk {
  repo: string;
  /** A full commit id, or a branch of the person's (what the engine's clone fetched last). */
  at: string;
  doc: WorkflowDocument;
  /** The version's pin (`sha256:…`). */
  harness: string;
  /** The version's build (ADR-0058): dressed as it is once it hashes to the pin. */
  build: KeptBuild;
  /** Repository settings written when the dress makes `.flowbench/config.env`. */
  set?: Readonly<Record<string, string>>;
  /** Run on the harness's version of files of the person's that conflict with it (theirs stay on their branch). */
  replace?: boolean;
  /**
   * Part 2b: plan the installable harness (`install.reads`, `install.plan`), its lock naming whose it
   * is. Another harness on `at` is never taken off for an install: it blocks it.
   */
  install?: Installed;
  /** ADR-0068: the install also carries the suggested way of working. */
  wayOfWorking?: 'skill';
}

/** A conflict between the harness and a file of the person's. */
export interface DressConflict {
  path: string;
  reason: string;
}

/** The dress planned for a run. */
export interface PlannedDress {
  /** The commit it was planned against: the run's base. */
  commit: string;
  harness: { name: string; version: string; hash: string };
  /** The harness the base held, taken off on the run branch first. */
  replaced?: { name: string; version: string };
  /** What the first commit of the run branch changes, by path. */
  files: Array<{ path: string; action: 'create' | 'update' | 'merge' | 'delete' }>;
  /** Files of the person's in the harness's place. A run is refused on them unless `replace`. */
  conflicts: DressConflict[];
  /** Why the dress cannot be made at all. */
  blockers: string[];
  /** The changes, ready for the engine (absent while there are conflicts or blockers). */
  dress?: StartDress;
  /** The agents whose hooks the harness declares (ADR-0058): the engine admits their steps only on a harness that runs hooks. */
  hooked?: string[];
}

export interface DressDeps {
  engine: EngineClient;
  compiler: CompilerPort;
  requestId: () => string;
  now: () => number;
}

const WRITES = new Set(['create', 'update', 'merge', 'delete', 'backup']);

async function ask<T extends keyof typeof CompilerAnswers>(d: DressDeps, type: T, body: unknown): Promise<Result<z.infer<(typeof CompilerAnswers)[T]>>> {
  const r = await d.compiler.handle({ id: d.requestId(), type, v: 1, at: new Date(d.now()).toISOString(), by: BY, body });
  if (!r.ok) return r;
  const p = CompilerAnswers[type].safeParse(r.value);
  if (!p.success) return fail('unavailable', `The Compiler answered "${type}" with something compiler/1.0 does not allow: ${p.error.message}`);
  return ok(p.data as z.infer<(typeof CompilerAnswers)[T]>);
}

/** Why the version does not compile here, as one refusal. */
function notCompiled(a: { problems: ReadonlyArray<{ message: string }> }): Result<never> {
  return fail('refused', `This version does not compile with this Compiler: ${a.problems.map((p) => p.message).slice(0, 3).join(' ')}`);
}

/** The repository as it is after `effects`, in memory: what the dress after an undress plans from. */
export function overlay(snap: RepoSnapshot, effects: readonly Effect[]): RepoSnapshot {
  const files = new Map(Object.entries(snap.files));
  let locks = [...snap.locks];
  let base = [...snap.base];
  const under = (path: string, dir: string): boolean => path === dir || path.startsWith(`${dir}/`);
  for (const e of effects) {
    switch (e.op) {
      case 'write':
        if (locks.some((l) => l.path === e.path)) locks = locks.map((l) => (l.path === e.path ? { ...l, text: e.content } : l));
        else files.set(e.path, e.content);
        break;
      case 'remove':
        files.delete(e.path);
        locks = locks.filter((l) => l.path !== e.path);
        base = base.filter((b) => `${b.dir}${b.path}` !== e.path);
        break;
      case 'removeTree':
        for (const k of [...files.keys()]) if (under(k, e.path)) files.delete(k);
        locks = locks.filter((l) => !under(l.path, e.path));
        base = base.filter((b) => !under(`${b.dir}${b.path}`, e.path));
        break;
    }
  }
  return { ...snap, files: Object.fromEntries(files), locks, base };
}

/** The undress's effects, then the paths it touched: a dress after it must read those too. */
const touched = (effects: readonly Effect[]): string[] => effects.map((e) => e.path);

/**
 * Plan the dress of `q.at` (ADR-0056): read the base through the engine, ask the Compiler, and
 * answer the changes with their hash, or the conflicts and blockers that stop them.
 */
export async function planRunDress(d: DressDeps, q: DressAsk): Promise<Result<PlannedDress>> {
  const first = await d.engine.read({ repo: q.repo, at: q.at, paths: [] });
  if (!first.ok) return first;
  const commit = first.value.commit;
  const pin = { doc: q.doc, harness: q.harness, build: q.build };
  const install = q.install;
  const reading = install === undefined ? ('dress.reads' as const) : ('install.reads' as const);
  const way = install !== undefined && q.wayOfWorking !== undefined ? { wayOfWorking: q.wayOfWorking } : {};
  const planning = (body: { repo: RepoSnapshot; options: object }) => (install === undefined ? ask(d, 'dress.plan', { ...pin, ...body }) : ask(d, 'install.plan', { ...pin, ...way, installed: install, ...body }));
  const options = { ...(q.set !== undefined && Object.keys(q.set).length > 0 ? { set: { ...q.set } } : {}), ...(q.replace === true ? { force: true } : {}) };

  const readFor = async (locks: RepoSnapshot['locks'], also: readonly string[] = []): Promise<Result<RepoReadAnswer>> => {
    const reads = await ask(d, reading, { ...pin, ...way, locks });
    if (!reads.ok) return reads;
    if (!reads.value.runnable) return notCompiled(reads.value);
    return d.engine.read({ repo: q.repo, at: commit, paths: [...new Set([...reads.value.files, ...also])].sort() });
  };

  const read = await readFor(first.value.snapshot.locks);
  if (!read.ok) return read;
  let snapshot = read.value.snapshot;
  let undress: DressAnswer | undefined;
  let plan = await planning({ repo: snapshot, options });
  if (!plan.ok) return plan;
  if (!plan.value.runnable) return notCompiled(plan.value);
  // another harness on the base: taken off on the run's branch, then this one laid down (never for an install: the person's own branch decides)
  if (install === undefined && plan.value.blockers.length > 0 && snapshot.locks.length > 0) {
    const off = await ask(d, 'undress.plan', { repo: snapshot, options: {} });
    if (!off.ok) return off;
    if (off.value.blockers.length === 0) {
      undress = off.value;
      const after = await readFor([], touched(off.value.effects));
      if (!after.ok) return after;
      snapshot = overlay(after.value.snapshot, off.value.effects);
      plan = await planning({ repo: snapshot, options });
      if (!plan.ok) return plan;
      if (!plan.value.runnable) return notCompiled(plan.value);
    }
  }
  const p = plan.value;
  const conflicts = p.steps.filter((s) => s.action === 'conflict').map((s) => ({ path: s.path, reason: s.reason }));
  const files = [...(undress?.steps ?? []), ...p.steps]
    .filter((s) => WRITES.has(s.action))
    .map((s) => ({ path: s.path, action: s.action === 'backup' ? ('update' as const) : (s.action as 'create' | 'update' | 'merge' | 'delete') }));
  const replaced = undress?.harness !== undefined ? { name: undress.harness.name, version: undress.harness.version } : undefined;
  const hooked = p.hooked ?? [];
  const out: PlannedDress = { commit, harness: p.harness, ...(replaced !== undefined ? { replaced } : {}), files, conflicts, blockers: p.blockers, ...(hooked.length ? { hooked } : {}) };
  if (p.blockers.length > 0 || conflicts.length > 0) return ok(out);
  const effects = [...(undress?.effects ?? []), ...p.effects];
  return ok({ ...out, dress: { effects, hash: fingerprint(effects), ...(hooked.length ? { hooked } : {}) } });
}
