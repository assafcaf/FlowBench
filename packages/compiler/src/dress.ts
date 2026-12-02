/**
 * Dressing, as the contract says it (docs/compiler-spec.md §5): what an applier reads from a
 * repository, the snapshot it sends back turned into the compiler's own, and the plan turned into
 * the ordered changes (`Effect`) an applier makes. The applier decides nothing: the effects say
 * every write, mode and removal.
 *
 * A dress that stops part way (a crash, a full disk) must be finished by planning again (D6). So the
 * effects start by writing the intent, the lock about to be written, to `DRESS_PENDING_PATH`; then
 * every write (base copies before the files they are the base of); then every removal; then the
 * lock; and last they remove the intent. A plan that finds an intent left behind plans from what the
 * stopped dress meant to record (`recoverLock`): the entries it merged and the files it created are
 * still known as the harness's, so a later undress removes them.
 */
import { DRESS_LOCK_PATHS, DRESS_PENDING_PATH, DressLock as DressLockSchema, fail, issuesText, ok, type DRESS_BASE_DIRS, type DRESS_STATE_PATHS, type Effect, type RepoSnapshot, type Result } from '@flowbench/contracts';
import { BASE_DIR, LEGACY_BASE_DIR, LEGACY_BASE_DIR_03, LEGACY_LOCK_PATH, LOCK_PATH, NEW_SUFFIX, baseCopies, baseKeyOf, basePath, extraPathsToRead, isLockFormat, lockChanged, normalizeLock } from '@flowbench/core';
import type { DressLock, DressMerge, DressPlan, FileTree, TargetSnapshot } from '@flowbench/schema';

/** A lock found in the repository, and where. */
export interface FoundLock {
  lock: DressLock;
  path: (typeof DRESS_LOCK_PATHS)[number];
}

/** What the repository says about its dress: its lock, and the intent of a dress that did not finish. */
export interface DressState {
  found: FoundLock | undefined;
  pending: DressLock | undefined;
}

/** A lock's text, proven: `undefined` when it is not a lock at all (not JSON, or another format), a refusal when it is a lock in a shape the compiler can't read. */
function parseLock(path: (typeof DRESS_STATE_PATHS)[number], text: string): Result<DressLock | undefined> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return ok(undefined);
  }
  if (typeof value !== 'object' || value === null || !('format' in value) || typeof value.format !== 'string' || !isLockFormat(value.format)) return ok(undefined);
  const proven = DressLockSchema.safeParse(value);
  if (!proven.success) return fail('invalid', `The lock at ${path} is not one the compiler reads: ${issuesText(proven.error.issues)}. Restore it from git, or undress and dress again.`);
  // the contract proves every field the compiler reads; the rest is kept as written (looseObject)
  return ok(proven.data);
}

/**
 * The lock the repository holds: the first of `DRESS_LOCK_PATHS` whose text is a lock (text at a
 * lock's place that is not JSON in a lock format is passed over, as an applier always has). One in
 * a lock format but not a lock's shape is refused, naming it: the compiler never plans from a lock
 * it can't read.
 */
export function lockOf(locks: RepoSnapshot['locks']): Result<FoundLock | undefined> {
  for (const path of DRESS_LOCK_PATHS) {
    const entry = locks.find((l) => l.path === path);
    if (entry === undefined) continue;
    const lock = parseLock(path, entry.text);
    if (!lock.ok) return lock;
    if (lock.value !== undefined) return ok({ lock: lock.value, path });
  }
  return ok(undefined);
}

/** The lock and the intent left by a dress that stopped; an intent that is not a lock is refused like a lock. */
export function stateOf(locks: RepoSnapshot['locks']): Result<DressState> {
  const found = lockOf(locks);
  if (!found.ok) return found;
  const entry = locks.find((l) => l.path === DRESS_PENDING_PATH);
  if (entry === undefined) return ok({ found: found.value, pending: undefined });
  const pending = parseLock(DRESS_PENDING_PATH, entry.text);
  if (!pending.ok) return pending;
  return ok({ found: found.value, pending: pending.value });
}

const unique = (xs: readonly string[]): string[] => [...new Set(xs)];

/** Two records of one merge: every entry either one added, and created if either created the file. */
function mergeBoth(a: DressMerge, b: DressMerge): DressMerge {
  if (a.policy === 'json-merge' && b.policy === 'json-merge') {
    const pointers = new Set(a.added.map((x) => x.pointer));
    return { ...a, added: [...a.added, ...b.added.filter((x) => !pointers.has(x.pointer))], created: a.created || b.created };
  }
  return { ...a, created: a.created || b.created };
}

type Lines = { added: string[]; created: boolean };

/** Two records of lines added to one file: every line either added, and created if either created it. */
function linesBoth(a: Lines | undefined, b: Lines | undefined): Lines | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return { added: unique([...a.added, ...b.added]), created: a.created || b.created };
}

/**
 * The lock to plan from: the repository's lock, plus what a dress that stopped meant to record (its
 * merges, the lines it added, the files it created). Files are not taken from the intent: the
 * planner knows a file as the harness's when its text is the harness's. An intent for another
 * harness than the lock's is not this dress's, and is passed over (the planner refuses that dress).
 */
export function recoverLock(state: DressState): DressLock | undefined {
  const { found, pending } = state;
  if (pending === undefined) return found?.lock;
  const p = normalizeLock(pending);
  if (found === undefined) return { ...p, files: [] };
  const o = normalizeLock(found.lock);
  if (o.harness.name !== p.harness.name) return found.lock;
  const merges = [...o.merges];
  for (const m of p.merges) {
    const i = merges.findIndex((x) => x.path === m.path && x.policy === m.policy);
    const at = merges[i];
    if (at === undefined) merges.push(m);
    else merges[i] = mergeBoth(at, m);
  }
  const gitattributes = linesBoth(o.gitattributes, p.gitattributes);
  return { ...o, merges, gitignore: linesBoth(o.gitignore, p.gitignore) ?? o.gitignore, ...(gitattributes === undefined ? {} : { gitattributes }) };
}

/** Every path to read besides the state files and base copies: what the lock and the harness name (as `readTarget` in the kit). */
export function readsOf(harness: FileTree, lock: DressLock | undefined): string[] {
  const paths = new Set<string>(extraPathsToRead(lock));
  for (const f of harness.files) {
    if (f.policy === 'harness-only' || f.target === undefined) continue;
    paths.add(f.target);
    if (f.policy === 'managed') paths.add(f.target + NEW_SUFFIX);
  }
  for (const f of lock?.files ?? []) paths.add(f.path);
  return [...paths].sort();
}

/** The key of a base copy: its repository path. The oldest folder kept copies without a suffix. */
function baseKey(dir: (typeof DRESS_BASE_DIRS)[number], path: string): string | undefined {
  return dir === LEGACY_BASE_DIR ? path : baseKeyOf(path);
}

/** The order base folders are read in: the oldest first, so the current place wins. */
const BASE_READ_ORDER = [LEGACY_BASE_DIR, LEGACY_BASE_DIR_03, BASE_DIR] as const;

/** The snapshot as the compiler's planner reads it, with `lock` as the lock it holds. */
export function targetOf(repo: RepoSnapshot, lock: DressLock | undefined, lockPath: string | undefined): TargetSnapshot {
  const base: Record<string, string> = {};
  for (const dir of BASE_READ_ORDER)
    for (const b of repo.base) {
      if (b.dir !== dir) continue;
      const key = baseKey(b.dir, b.path);
      if (key !== undefined) base[key] = b.text;
    }
  return { ...(lock === undefined ? {} : { lock }), ...(lockPath === undefined ? {} : { lockPath }), files: { ...repo.files }, base, git: { isRepo: repo.git.isRepo, dirtyPaths: [...repo.git.dirtyPaths] } };
}

type Mode = Extract<Effect, { op: 'write' }>['mode'];

/** A step's mode: what it says, or the mode the file has when it says nothing. */
const exe = (executable: boolean | undefined): Mode => (executable === undefined ? 'keep' : executable ? 'exec' : 'plain');

const byPath = (x: { path: string }, y: { path: string }): number => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0);

/**
 * The changes that apply `plan`, in order (see the top of this file). None when a blocker stops the
 * plan. `target` is the repository as it is (its real lock, not a recovered one: what is on disk
 * decides what is written); `harness` is the harness dressed, `undefined` for an undress.
 */
export function effectsOf(plan: DressPlan, repo: RepoSnapshot, target: TargetSnapshot, harness: FileTree | undefined): Effect[] {
  if (plan.blockers.length > 0) return [];
  const writes: Effect[] = [];
  const removes: Effect[] = [];
  const has = (p: string): boolean => Object.hasOwn(target.files, p);
  const b = baseCopies(harness, target, plan);
  // base copies first: a copy of the bytes before a merge must be safe before the merge is made
  for (const dir of [LEGACY_BASE_DIR, LEGACY_BASE_DIR_03] as const) {
    const held = repo.base.filter((x) => x.dir === dir).sort(byPath);
    if (held.length === 0) continue;
    if (harness !== undefined)
      for (const x of held) {
        const key = baseKey(dir, x.path);
        if (key === undefined || b.remove.includes(key) || Object.hasOwn(b.write, key)) continue;
        writes.push({ op: 'write', path: basePath(key), content: x.text, mode: 'plain' });
      }
    removes.push({ op: 'removeTree', path: dir.slice(0, -1) });
  }
  for (const [p, c] of Object.entries(b.write)) writes.push({ op: 'write', path: basePath(p), content: c, mode: 'plain' });
  for (const s of plan.steps) {
    switch (s.action) {
      case 'backup': {
        const current = target.files[s.path];
        if (current !== undefined) writes.push({ op: 'write', path: `${s.path}.bak`, content: current, mode: 'keep' });
        if (s.content === undefined) removes.push({ op: 'remove', path: s.path });
        else writes.push({ op: 'write', path: s.path, content: s.content, mode: exe(s.executable) });
        break;
      }
      case 'delete':
        removes.push({ op: 'remove', path: s.path });
        break;
      case 'create':
      case 'update':
      case 'merge':
        if (s.content !== undefined) writes.push({ op: 'write', path: s.path, content: s.content, mode: s.policy === 'managed' || s.policy === 'once' || !has(s.path) ? exe(s.executable ?? false) : 'keep' });
        break;
      case 'skip':
      case 'conflict':
      case 'keep':
      case 'orphan':
        break;
    }
  }
  if (repo.locks.some((l) => l.path === LEGACY_LOCK_PATH)) removes.push({ op: 'remove', path: LEGACY_LOCK_PATH });
  for (const p of b.remove) removes.push({ op: 'remove', path: basePath(p) });
  const lock: Effect[] = [];
  if (harness !== undefined) {
    if (lockChanged(plan, target)) lock.push({ op: 'write', path: LOCK_PATH, content: `${JSON.stringify(plan.lock, null, 2)}\n`, mode: 'plain' });
  } else if (repo.locks.some((l) => l.path === LOCK_PATH)) lock.push({ op: 'remove', path: LOCK_PATH });
  const work = [...writes, ...removes, ...lock];
  const pendingHere = repo.locks.some((l) => l.path === DRESS_PENDING_PATH);
  if (work.length === 0) return pendingHere ? [{ op: 'remove', path: DRESS_PENDING_PATH }] : [];
  const intent: Effect[] = harness === undefined ? [] : [{ op: 'write', path: DRESS_PENDING_PATH, content: `${JSON.stringify(plan.lock, null, 2)}\n`, mode: 'plain' }];
  const done: Effect[] = harness !== undefined || pendingHere ? [{ op: 'remove', path: DRESS_PENDING_PATH }] : [];
  return [...intent, ...work, ...done];
}
