/**
 * planDress / planUndress (04-architecture §6). Pure: the caller reads the target into a
 * `TargetSnapshot`, prints the plan and, unless it is a dry run, applies it:
 *
 * - each step writes `content` to `path` (create, update, merge), or removes `path` (delete);
 *   `backup` first copies the current file to `<path>.bak`, then writes `content`, or removes
 *   the file when the step has no content (undress --force); skip, keep, orphan and conflict
 *   write nothing. A conflict on an edited file comes with a `create` step for
 *   `<path>.flowbench-new` holding the new version.
 * - base copies: `baseCopies(harness, target, plan)` says which base copies to write and remove
 *   (always the harness version of a managed file, never a merge). A base copy of `<path>` is
 *   stored at `basePath(<path>)` = `.flowbench/base/<path>.base`: the `.base` suffix keeps
 *   Claude Code from loading a copy of a skill, agent or command as a second one. Older dresses
 *   kept them in `LEGACY_BASE_DIR` (`.claude/flowbench.base/<path>`); appliers read both and
 *   remove the legacy folder.
 * - the lock (`LOCK_PATH`) last, and only when `lockChanged(plan, target)`; undress removes it.
 *
 * - the pre-dress settings.json: the first dress that adds entries to an existing
 *   `.claude/settings.json` keeps its original bytes at `basePath(SETTINGS_PATH)`; undress
 *   restores those bytes when the result equals them as JSON (only the format would differ).
 *
 * Lock sha256 of a managed file = the sha256 of the harness version (= its base copy), so a
 * merged file counts as edited and the next upgrade merges again instead of overwriting.
 */
import {
  LOCK_FORMAT,
  type DressAction,
  type DressLock,
  type DressOptions,
  type DressPlan,
  type DressStep,
  type FileEntry,
  type FilePolicy,
  type FileTree,
  type TargetSnapshot,
} from '@flowbench/schema';
import { canonicalJson } from '../text/canonical.js';
import { sha256Hex } from '../text/hash.js';
import { deepEqual, hasAddition, mergeJson, parseObject, removeAddition, stringifyLike, type Addition, type Json } from './json.js';
import {
  appendLines,
  applySet,
  blockNameIn,
  findBlock,
  linesOf,
  markedBlock,
  merge3,
  missingLines,
  removeBlock,
  removeLines,
  upsertBlock,
} from './text.js';

export const LOCK_PATH = '.flowbench/lock.json';
export const BASE_DIR = '.flowbench/base/';
export const BASE_SUFFIX = '.base';
/** Where dresses before kit 0.2.0 kept base copies (no suffix). Read on upgrade, then removed. */
export const LEGACY_BASE_DIR = '.claude/flowbench.base/';
/** Kit 0.3 (and earlier) kept the runtime under `.claude/flowbench/`: the lock, base copies
 *  (with the `.base` suffix) and config.env. A dress reads them there and moves them. */
export const LEGACY_LOCK_PATH = '.claude/flowbench.lock.json';
export const LEGACY_BASE_DIR_03 = '.claude/flowbench/base/';
export const CONFIG_PATH = '.flowbench/config.env';
export const LEGACY_CONFIG_PATH = '.claude/flowbench/config.env';

/** Target-relative path of the base copy of `path`. */
export function basePath(path: string): string {
  return BASE_DIR + path + BASE_SUFFIX;
}

/** The target path a file under `BASE_DIR` is the base copy of (`rel` is relative to BASE_DIR);
 *  `undefined` for a file that is not a base copy. */
export function baseKeyOf(rel: string): string | undefined {
  return rel.endsWith(BASE_SUFFIX) && rel.length > BASE_SUFFIX.length ? rel.slice(0, -BASE_SUFFIX.length) : undefined;
}
export const SETTINGS_PATH = '.claude/settings.json';
export const CLAUDE_MD_PATH = 'CLAUDE.md';
export const GITIGNORE_PATH = '.gitignore';
export const NEW_SUFFIX = '.flowbench-new';
export const BAK_SUFFIX = '.bak';

export const DRESS_ACTIONS: readonly DressAction[] = [
  'create', 'update', 'skip', 'merge', 'conflict', 'keep', 'delete', 'orphan', 'backup',
];
const WRITES: ReadonlySet<DressAction> = new Set(['create', 'update', 'merge', 'delete', 'backup']);

type HarnessInfo = DressLock['harness'];

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** Name, version and versions of the compiler and kit, from `harness.lock.json` (flat or
 *  nested under `harness`), falling back to `harness.json`; hashes come from the tree. */
export function harnessInfo(tree: FileTree): HarnessInfo {
  const read = (path: string): Record<string, unknown> => {
    const f = tree.files.find((e) => e.path === path);
    if (!f) return {};
    try {
      const v = JSON.parse(f.content) as unknown;
      return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  };
  const lock = read('harness.lock.json');
  const nested = (lock.harness && typeof lock.harness === 'object' ? lock.harness : {}) as Record<string, unknown>;
  const src = (read('harness.json').harness ?? {}) as Record<string, unknown>;
  const pick = (k: string) => str(nested[k]) ?? str(lock[k]);
  const sub = (k: string) => str((lock[k] as Record<string, unknown> | undefined)?.version);
  return {
    name: pick('name') ?? str(src.name) ?? '',
    version: pick('version') ?? str(src.version) ?? '',
    hash: tree.hash,
    sourceHash: tree.sourceHash,
    compilerVersion: pick('compilerVersion') ?? sub('compiler') ?? '',
    kitVersion: pick('kitVersion') ?? sub('kit') ?? '',
  };
}

function emptySummary(): Record<DressAction, number> {
  return Object.fromEntries(DRESS_ACTIONS.map((a) => [a, 0])) as Record<DressAction, number>;
}

function finish(
  harness: DressPlan['harness'],
  lockFound: DressLock | undefined,
  steps: DressStep[],
  blockers: string[],
  lock: DressLock,
  target: TargetSnapshot,
  opts: DressOptions,
): DressPlan {
  steps.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  if (!opts.noGit && !target.git.isRepo)
    blockers.unshift('The target is not a git repository, so nothing could be undone. Run `git init` first, or pass --no-git.');
  if (!opts.allowDirty && !opts.noGit && target.git.isRepo) {
    const dirty = new Set(target.git.dirtyPaths);
    const hit = steps.filter((s) => WRITES.has(s.action) && dirty.has(s.path)).map((s) => s.path);
    if (hit.length)
      blockers.push(`${hit.join(', ')} ${hit.length > 1 ? 'have' : 'has'} uncommitted changes. Commit or stash them, or pass --allow-dirty.`);
  }
  const summary = emptySummary();
  for (const s of steps) summary[s.action]++;
  const previous = lockFound
    ? { name: lockFound.harness.name, version: lockFound.harness.version, hash: lockFound.harness.hash }
    : undefined;
  return { harness, ...(previous ? { previous } : {}), steps, summary, blockers, lock };
}

/* ════════════════════════════ dress ════════════════════════════ */

export function planDress(harness: FileTree, target: TargetSnapshot, opts: DressOptions = {}): DressPlan {
  const info = harnessInfo(harness);
  const blockers: string[] = [];
  const steps: DressStep[] = [];
  let prev = target.lock;
  if (prev && prev.harness.name !== info.name) {
    blockers.push(
      `This repo is dressed with the harness "${prev.harness.name}", not "${info.name}". Undress it first (flowbench undress).`,
    );
    prev = undefined;
  }
  const prevFiles = new Map((prev?.files ?? []).map((f) => [f.path, f]));
  const lockFiles: DressLock['files'] = [];
  const payload = harness.files.filter((f): f is FileEntry & { target: string } => f.policy !== 'harness-only' && !!f.target);
  const byPolicy = (p: FilePolicy) => payload.filter((f) => f.policy === p);
  const cur = (p: string) => (Object.hasOwn(target.files, p) ? target.files[p] : undefined);

  /* managed */
  for (const f of byPolicy('managed')) {
    const p = f.target;
    const now = cur(p);
    const inLock = prevFiles.get(p);
    const step = (action: DressAction, reason: string, content?: string): void => {
      steps.push({ path: p, action, policy: 'managed', reason, ...(content !== undefined ? { content, executable: f.executable } : {}) });
    };
    const record = () => lockFiles.push({ path: p, sha256: f.sha256, policy: 'managed' });
    const keepOld = () => inLock && lockFiles.push(inLock);
    const conflict = (reason: string, beside: boolean) => {
      if (opts.force) {
        step('backup', `${reason}; --force: your copy goes to ${p}${BAK_SUFFIX}, then it is replaced`, f.content);
        record();
        return;
      }
      step('conflict', reason);
      keepOld();
      if (beside)
        steps.push({
          path: p + NEW_SUFFIX,
          action: cur(p + NEW_SUFFIX) === f.content ? 'skip' : cur(p + NEW_SUFFIX) === undefined ? 'create' : 'update',
          policy: 'managed',
          reason: `the new version of ${p}; merge it into yours by hand, then delete this file`,
          content: f.content,
          executable: f.executable,
        });
    };

    if (now === undefined) {
      step('create', inLock ? 'it was deleted; writing it again' : 'new file', f.content);
      record();
    } else if (now === f.content) {
      step('skip', 'already up to date');
      record();
    } else if (!inLock) {
      conflict('a file of yours already exists here and this harness does not own it', false);
    } else if (sha256Hex(now) === inLock.sha256) {
      step('update', 'unchanged since the last dress; the harness has a new version', f.content);
      record();
    } else {
      const base = Object.hasOwn(target.base, p) ? target.base[p] : undefined;
      if (base === f.content) {
        step('keep', 'you edited this file and the harness version is unchanged; yours is kept');
        record();
      } else if (base === undefined) {
        conflict('you edited this file and its base copy is missing, so it cannot be merged', true);
      } else {
        const merged = merge3(now, base, f.content);
        if (merged === undefined) conflict('you edited this file and the harness changed the same lines', true);
        else {
          step('merge', 'you edited this file and the harness changed it too; both changes merged cleanly', merged);
          record();
        }
      }
    }
  }

  /* gone from the new harness (deletes come from the lock) */
  const payloadPaths = new Set(payload.map((f) => f.target));
  const configMoved = byPolicy('once').some((f) => f.target === CONFIG_PATH) && cur(CONFIG_PATH) === undefined;
  for (const old of prev?.files ?? []) {
    if (payloadPaths.has(old.path)) continue;
    const now = cur(old.path);
    if (now === undefined) continue;
    if (old.path === LEGACY_CONFIG_PATH && configMoved)
      steps.push({ path: old.path, action: 'delete', policy: old.policy, reason: `moved to ${CONFIG_PATH}` });
    else if (sha256Hex(now) === old.sha256)
      steps.push({ path: old.path, action: 'delete', policy: old.policy, reason: 'no longer in the harness and unchanged' });
    else
      steps.push({ path: old.path, action: 'orphan', policy: old.policy, reason: 'no longer in the harness, but you edited it; left in place and now yours' });
  }

  /* once */
  for (const f of byPolicy('once')) {
    const p = f.target;
    const now = cur(p);
    const legacy = p === CONFIG_PATH && now === undefined ? cur(LEGACY_CONFIG_PATH) : undefined;
    if (legacy !== undefined) {
      steps.push({ path: p, action: 'create', policy: 'once', reason: `moved from ${LEGACY_CONFIG_PATH}, as it is; still yours`, content: legacy, executable: f.executable });
      lockFiles.push({ path: p, sha256: sha256Hex(legacy), policy: 'once' });
    } else if (now === undefined) {
      const content = applySet(f.content, opts.set);
      steps.push({ path: p, action: 'create', policy: 'once', reason: 'new file; yours to edit from now on', content, executable: f.executable });
      lockFiles.push({ path: p, sha256: sha256Hex(content), policy: 'once' });
    } else {
      steps.push({ path: p, action: 'keep', policy: 'once', reason: 'yours once written; never changed by a dress' });
      const old = prevFiles.get(p);
      if (old) lockFiles.push(old);
    }
  }

  /* json-merge (settings.json) */
  const settings = planSettings(byPolicy('json-merge')[0], cur(SETTINGS_PATH), prev, steps, blockers);
  /* md-block (CLAUDE.md) */
  const claudeMd = planClaudeMd(byPolicy('md-block')[0], cur(CLAUDE_MD_PATH), prev, info.name, steps);
  /* lines (.gitignore) */
  const gitignore = planGitignore(byPolicy('lines')[0], cur(GITIGNORE_PATH), prev, steps);

  lockFiles.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const lock: DressLock = { format: LOCK_FORMAT, harness: info, files: lockFiles, settings, claudeMd, gitignore };
  return finish({ name: info.name, version: info.version, hash: info.hash }, target.lock, steps, blockers, lock, target, opts);
}

function planSettings(
  f: FileEntry | undefined,
  now: string | undefined,
  prev: DressLock | undefined,
  steps: DressStep[],
  blockers: string[],
): DressLock['settings'] {
  const path = (f?.target ?? SETTINGS_PATH) as typeof SETTINGS_PATH;
  const prevAdded: Addition[] = prev?.settings.added ?? [];
  const keepPrev = (): DressLock['settings'] => ({ path, added: prevAdded, created: prev?.settings.created ?? false });
  if (!f && !prevAdded.length) return { path, added: [], created: false };
  let user: Record<string, Json> = {};
  if (now !== undefined) {
    const parsed = parseObject(now);
    if (!parsed.ok) {
      blockers.push(`${path} is not valid JSON (${parsed.error}). Fix it, then dress again.`);
      steps.push({ path, action: 'conflict', policy: 'json-merge', reason: 'not valid JSON, so it cannot be merged' });
      return keepPrev();
    }
    user = parsed.value;
  }
  let ours: Record<string, Json> = {};
  if (f) {
    const p = parseObject(f.content);
    if (p.ok) ours = p.value;
  }
  // drop our earlier additions the new fragment no longer has (upgrade), keep the rest
  let removed = 0;
  const kept: Addition[] = [];
  for (const a of prevAdded) {
    if (!hasAddition(user, a)) continue;
    if (hasAddition(ours, a)) kept.push(a);
    else if (removeAddition(user, a)) removed++;
  }
  const added = mergeJson(user, ours);
  const created = (prev?.settings.created ?? false) || now === undefined;
  const all = [...kept, ...added];
  if (!added.length && !removed) {
    if (now !== undefined) steps.push({ path, action: 'skip', policy: 'json-merge', reason: 'already has every entry the harness needs' });
  } else {
    const content = stringifyLike(user, now);
    const what = `${added.length} entr${added.length === 1 ? 'y' : 'ies'} added${removed ? `, ${removed} old one${removed === 1 ? '' : 's'} removed` : ''}; your entries are kept`;
    steps.push({ path, action: now === undefined ? 'create' : 'update', policy: 'json-merge', reason: what, content });
  }
  return { path, added: all, created };
}

function planClaudeMd(
  f: FileEntry | undefined,
  now: string | undefined,
  prev: DressLock | undefined,
  harnessName: string,
  steps: DressStep[],
): DressLock['claudeMd'] {
  const path = CLAUDE_MD_PATH;
  if (!f) {
    if (prev?.claudeMd.block && now !== undefined && findBlock(now, prev.claudeMd.block)) {
      const rest = removeBlock(now, prev.claudeMd.block);
      if (prev.claudeMd.created && rest.trim() === '')
        steps.push({ path, action: 'delete', policy: 'md-block', reason: 'the harness no longer has a CLAUDE.md block' });
      else steps.push({ path, action: 'update', policy: 'md-block', reason: 'the harness no longer has a CLAUDE.md block; removed', content: rest });
    }
    return { path, block: '', sha256: '', created: false };
  }
  const name = blockNameIn(f.content) ?? harnessName;
  const block = markedBlock(name, f.content);
  const next = upsertBlock(now, block, name);
  const created = now === undefined || (prev?.claudeMd.created ?? false);
  if (now === next) steps.push({ path, action: 'skip', policy: 'md-block', reason: 'the block is up to date' });
  else
    steps.push({
      path,
      action: now === undefined ? 'create' : 'update',
      policy: 'md-block',
      reason: now === undefined ? 'new file with the harness block' : findBlock(now, name) ? 'block replaced; the rest of the file is yours and kept' : 'block appended; the rest of the file is kept',
      content: next,
    });
  return { path, block: name, sha256: sha256Hex(block), created };
}

function planGitignore(
  f: FileEntry | undefined,
  now: string | undefined,
  prev: DressLock | undefined,
  steps: DressStep[],
): DressLock['gitignore'] {
  const have = new Set((now ?? '').split('\n'));
  const keptPrev = (prev?.gitignore.added ?? []).filter((l) => have.has(l));
  const created = (prev?.gitignore.created ?? false) || (now === undefined && !!f);
  if (!f) return { added: keptPrev, created: prev?.gitignore.created ?? false };
  const missing = missingLines(now, linesOf(f.content));
  if (!missing.length) steps.push({ path: GITIGNORE_PATH, action: 'skip', policy: 'lines', reason: 'already ignores everything the harness needs' });
  else
    steps.push({
      path: GITIGNORE_PATH,
      action: now === undefined ? 'create' : 'update',
      policy: 'lines',
      reason: `${missing.length} line${missing.length === 1 ? '' : 's'} appended: ${missing.join(' ')}`,
      content: appendLines(now, missing),
    });
  return { added: [...keptPrev, ...missing.filter((l) => !keptPrev.includes(l))], created };
}

/* ════════════════════════════ undress ════════════════════════════ */

/** Reverse a dress from the lock. `plan.lock` is the lock being removed. */
export function planUndress(target: TargetSnapshot, opts: DressOptions = {}): DressPlan {
  const lock = target.lock;
  const steps: DressStep[] = [];
  const blockers: string[] = [];
  const cur = (p: string) => (Object.hasOwn(target.files, p) ? target.files[p] : undefined);
  if (!lock) {
    blockers.push(`This repo is not dressed: ${LOCK_PATH} is missing, so there is nothing to undo.`);
    const empty: DressLock = {
      format: LOCK_FORMAT,
      harness: { name: '', version: '', hash: '', sourceHash: '', compilerVersion: '', kitVersion: '' },
      files: [],
      settings: { path: SETTINGS_PATH, added: [], created: false },
      claudeMd: { path: CLAUDE_MD_PATH, block: '', sha256: '', created: false },
      gitignore: { added: [], created: false },
    };
    return finish({ name: '', version: '', hash: '' }, undefined, steps, blockers, empty, target, opts);
  }

  for (const f of lock.files) {
    const now = cur(f.path);
    if (now === undefined) continue;
    if (sha256Hex(now) === f.sha256) steps.push({ path: f.path, action: 'delete', policy: f.policy, reason: 'written by the harness and unchanged' });
    else if (opts.force)
      steps.push({ path: f.path, action: 'backup', policy: f.policy, reason: `you edited it; --force: your copy goes to ${f.path}${BAK_SUFFIX}, then it is removed` });
    else steps.push({ path: f.path, action: 'keep', policy: f.policy, reason: 'you edited it, so it stays (use --force to remove it with a backup)' });
  }

  const s = cur(lock.settings.path);
  if (s !== undefined && lock.settings.added.length) {
    const parsed = parseObject(s);
    if (!parsed.ok) {
      blockers.push(`${lock.settings.path} is not valid JSON (${parsed.error}). Fix it, then undress again.`);
      steps.push({ path: lock.settings.path, action: 'conflict', policy: 'json-merge', reason: 'not valid JSON, so our entries cannot be removed' });
    } else {
      const v = parsed.value;
      let n = 0;
      for (const a of [...lock.settings.added].reverse()) if (removeAddition(v, a)) n++;
      if (lock.settings.created && Object.keys(v).length === 0)
        steps.push({ path: lock.settings.path, action: 'delete', policy: 'json-merge', reason: 'created by the harness and holds nothing else' });
      else if (n) {
        // the user's original bytes when nothing else changed, so the format comes back too
        const orig = Object.hasOwn(target.base, lock.settings.path) ? target.base[lock.settings.path] : undefined;
        const o = orig === undefined ? undefined : parseObject(orig);
        const content = o?.ok && deepEqual(o.value, v) ? orig! : stringifyLike(v, s);
        steps.push({ path: lock.settings.path, action: 'update', policy: 'json-merge', reason: `${n} harness entr${n === 1 ? 'y' : 'ies'} removed; yours are kept`, content });
      }
    }
  }

  const md = cur(CLAUDE_MD_PATH);
  if (md !== undefined && lock.claudeMd.block && findBlock(md, lock.claudeMd.block)) {
    const rest = removeBlock(md, lock.claudeMd.block);
    if (lock.claudeMd.created && rest.trim() === '')
      steps.push({ path: CLAUDE_MD_PATH, action: 'delete', policy: 'md-block', reason: 'created by the harness and holds nothing else' });
    else steps.push({ path: CLAUDE_MD_PATH, action: 'update', policy: 'md-block', reason: 'harness block removed; the rest is kept', content: rest });
  }

  const gi = cur(GITIGNORE_PATH);
  if (gi !== undefined && lock.gitignore.added.length) {
    const rest = removeLines(gi, lock.gitignore.added);
    if (lock.gitignore.created && rest.trim() === '')
      steps.push({ path: GITIGNORE_PATH, action: 'delete', policy: 'lines', reason: 'created by the harness and holds nothing else' });
    else if (rest !== gi) steps.push({ path: GITIGNORE_PATH, action: 'update', policy: 'lines', reason: 'harness lines removed', content: rest });
  }

  return finish(
    { name: lock.harness.name, version: lock.harness.version, hash: lock.harness.hash },
    lock,
    steps,
    blockers,
    lock,
    target,
    opts,
  );
}

/* ════════════════════════════ helpers for the applier ════════════════════════════ */

/** Base copies to write (target path → content, stored at `basePath(path)`) and to remove.
 *  Pass `undefined` for an undress plan: every base copy is removed. */
export function baseCopies(
  harness: FileTree | undefined,
  target: TargetSnapshot,
  plan: DressPlan,
): { write: Record<string, string>; remove: string[] } {
  const write: Record<string, string> = {};
  const keep = new Set<string>();
  if (harness) {
    const byTarget = new Map(harness.files.filter((f) => f.policy === 'managed' && f.target).map((f) => [f.target!, f]));
    for (const l of plan.lock.files) {
      if (l.policy !== 'managed') continue;
      keep.add(l.path);
      const f = byTarget.get(l.path);
      if (f && f.sha256 === l.sha256 && target.base[l.path] !== f.content) write[l.path] = f.content;
    }
  }
  // the pre-dress settings.json: written by the first dress that changes it, kept while dressed
  const sp = plan.lock.settings.path;
  if (harness && plan.lock.settings.added.length) {
    const now = Object.hasOwn(target.files, sp) ? target.files[sp] : undefined;
    const changes = plan.steps.some((s) => s.path === sp && s.action === 'update');
    if (Object.hasOwn(target.base, sp)) keep.add(sp);
    else if (now !== undefined && changes && !target.lock?.settings.added.length) {
      write[sp] = now;
      keep.add(sp);
    }
  }
  const remove = Object.keys(target.base).filter((p) => !keep.has(p)).sort();
  return { write, remove };
}

/** False when applying the plan would leave the lock as it is (then it is not rewritten). */
export function lockChanged(plan: DressPlan, target: TargetSnapshot): boolean {
  return !target.lock || target.lockPath === LEGACY_LOCK_PATH || canonicalJson(target.lock) !== canonicalJson(plan.lock);
}

/** True when a plan writes or removes nothing at all (idempotent re-dress). */
export function planIsNoop(plan: DressPlan, target: TargetSnapshot, harness?: FileTree): boolean {
  if (plan.steps.some((s) => WRITES.has(s.action))) return false;
  const b = baseCopies(harness, target, plan);
  return !Object.keys(b.write).length && !b.remove.length && !lockChanged(plan, target);
}
