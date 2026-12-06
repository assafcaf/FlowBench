/**
 * planDress / planUndress (04-architecture §6). Pure: the caller reads the target into a
 * `TargetSnapshot`, prints the plan and, unless it is a dry run, applies it:
 *
 * - each step writes `content` to `path` (create, update, merge), or removes `path` (delete);
 *   `backup` first copies the current file to `<path>.bak`, then writes `content`, or removes
 *   the file when the step has no content (undress --force); skip, keep, orphan and conflict
 *   write nothing. A conflict on a managed file (edited, or a file of yours the harness does not
 *   own) comes with a `create` step for `<path>.flowbench-new` holding the new version;
 *   `fb.sh preflight` fails while such a file is left.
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
  LOCK_FORMAT_V1,
  type DressAction,
  type DressMerge,
  type DressLock,
  type DressOptions,
  type DressPlan,
  type DressStep,
  type FileEntry,
  type FilePolicy,
  type FileTree,
  type Manifest,
  type TargetSnapshot,
} from '@flowbench/schema';
import { canonicalJson } from '../text/canonical.js';
import { sha256Hex } from '../text/hash.js';
import { ownerOf, WHOLE_ENTRIES } from './layout.js';
import { deepEqual, hasAddition, isObject, mergeJson, parseObject, removeAddition, stringifyLike, type Addition, type Json } from './json.js';
import {
  addMissingKeys,
  appendLines,
  applySet,
  envValue,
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
import { must } from '../fault.js';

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
export const AGENTS_MD_PATH = 'AGENTS.md';
export const GITIGNORE_PATH = '.gitignore';
export const GITATTRIBUTES_PATH = '.gitattributes';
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
  const nested = (lock['harness'] && typeof lock['harness'] === 'object' ? lock['harness'] : {}) as Record<string, unknown>;
  const src = (read('harness.json')['harness'] ?? {}) as Record<string, unknown>;
  const pick = (k: string) => str(nested[k]) ?? str(lock[k]);
  const sub = (k: string) => str((lock[k] as Record<string, unknown> | undefined)?.['version']);
  return {
    name: pick('name') ?? str(src['name']) ?? '',
    version: pick('version') ?? str(src['version']) ?? '',
    hash: tree.hash,
    sourceHash: tree.sourceHash,
    compilerVersion: pick('compilerVersion') ?? sub('compiler') ?? '',
    kitVersion: pick('kitVersion') ?? sub('kit') ?? '',
  };
}

type JsonMerge = Extract<DressMerge, { policy: 'json-merge' }>;
type MdMerge = Extract<DressMerge, { policy: 'md-block' }>;

/** Lock formats a reader accepts. */
export const isLockFormat = (f: unknown): boolean => f === LOCK_FORMAT || f === LOCK_FORMAT_V1;

/** A lock in the v2 shape: a v1 lock's `settings` and `claudeMd` become `merges`, its files get
 *  owners and its targets are Claude's. A v2 lock is returned as it is. */
export function normalizeLock(l: DressLock): DressLock & { merges: DressMerge[]; targets: string[] } {
  if (l.format === LOCK_FORMAT && l.merges) return { ...l, merges: l.merges, targets: l.targets ?? ['claude'] };
  const merges: DressMerge[] = [];
  if (l.settings && (l.settings.added.length || l.settings.created))
    merges.push({ path: l.settings.path, policy: 'json-merge', owner: ownerOf(l.settings.path), added: l.settings.added, created: l.settings.created });
  if (l.claudeMd?.block) merges.push({ path: l.claudeMd.path, policy: 'md-block', owner: ownerOf(l.claudeMd.path), block: l.claudeMd.block, sha256: l.claudeMd.sha256, created: l.claudeMd.created });
  const { settings: _s, claudeMd: _c, ...rest } = l;
  return { ...rest, format: LOCK_FORMAT, targets: l.targets ?? ['claude'], files: l.files.map((f) => ({ ...f, owner: f.owner ?? ownerOf(f.path) })), merges };
}

/** The merge paths a lock names (any format). */
export const mergePathsOf = (l: DressLock | undefined): string[] => (l ? normalizeLock(l).merges.map((m) => m.path) : []);

/** The targets of a compiled harness (harness.lock.json `targets`, default Claude). */
export function harnessTargets(tree: FileTree): string[] {
  const f = tree.files.find((e) => e.path === 'harness.lock.json');
  try {
    const v = f ? (JSON.parse(f.content) as { targets?: unknown }) : {};
    return Array.isArray(v.targets) && v.targets.every((t) => typeof t === 'string') ? v.targets : ['claude'];
  } catch {
    return ['claude'];
  }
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

/** What every phase of a dress reads, and the lists they fill (in phase order). */
interface DressCtx {
  target: TargetSnapshot;
  opts: DressOptions;
  info: HarnessInfo;
  /** The lock of the last dress, when it was this harness's (`undefined` for another one). */
  prev: ReturnType<typeof normalizeLock> | undefined;
  prevFiles: Map<string, DressLock['files'][number]>;
  /** The harness files that land in the repo (not harness-only), each with its target path. */
  payload: Array<FileEntry & { target: string }>;
  byPolicy: (p: FilePolicy) => Array<FileEntry & { target: string }>;
  /** The repo's current content of a path, `undefined` when it has none. */
  cur: (p: string) => string | undefined;
  steps: DressStep[];
  blockers: string[];
  lockFiles: DressLock['files'];
}

export function planDress(harness: FileTree, target: TargetSnapshot, opts: DressOptions = {}): DressPlan {
  const info = harnessInfo(harness);
  const blockers: string[] = [];
  const prev = previousLock(info, target, blockers);
  const payload = harness.files.filter((f): f is FileEntry & { target: string } => f.policy !== 'harness-only' && !!f.target);
  const ctx: DressCtx = {
    target,
    opts,
    info,
    prev,
    prevFiles: new Map((prev?.files ?? []).map((f) => [f.path, f])),
    payload,
    byPolicy: (p) => payload.filter((f) => f.policy === p),
    cur: (p) => (Object.hasOwn(target.files, p) ? target.files[p] : undefined),
    steps: [],
    blockers,
    lockFiles: [],
  };

  planManaged(ctx);
  planGone(ctx);
  planOnce(ctx);
  const merges = planMerges(ctx);
  const { gitignore, gitattributes } = planLineFiles(ctx);

  ctx.lockFiles.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const lock: DressLock = {
    format: LOCK_FORMAT,
    harness: info,
    targets: harnessTargets(harness),
    files: ctx.lockFiles,
    merges,
    gitignore,
    ...(gitattributes.added.length || gitattributes.created ? { gitattributes } : {}),
  };
  const plan = finish({ name: info.name, version: info.version, hash: info.hash }, target.lock, ctx.steps, blockers, lock, target, opts);
  const needs = needsPicked(harness, ctx);
  return needs.length ? { ...plan, needs } : plan;
}

/** Each need of the harness (manifest params with `need`) and the value config.env will hold. */
function needsPicked(harness: FileTree, ctx: DressCtx): NonNullable<DressPlan['needs']> {
  let params: Manifest['params'];
  try {
    const f = harness.files.find((e) => e.path === 'manifest.json');
    params = f ? ((JSON.parse(f.content) as Partial<Manifest>).params ?? []) : [];
  } catch {
    return [];
  }
  const step = ctx.steps.find((x) => x.path === CONFIG_PATH);
  const text = step?.content ?? ctx.cur(CONFIG_PATH) ?? '';
  return params
    .filter((p) => p.need)
    .map((p) => ({ need: must(p.need, 'p.need'), key: p.name, choices: p.choices ?? [], value: envValue(text, p.name) ?? '', ...(p.optional ? { optional: true as const } : {}) }));
}

/** The lock of the last dress, normalised; a lock of another harness blocks the dress and counts
 *  as none. */
function previousLock(info: HarnessInfo, target: TargetSnapshot, blockers: string[]): DressCtx['prev'] {
  const prev = target.lock ? normalizeLock(target.lock) : undefined;
  if (prev && prev.harness.name !== info.name) {
    blockers.push(
      `This repo is dressed with the harness "${prev.harness.name}", not "${info.name}". Undress it first: \`flowbench undress <repo>\` shows what it would remove, then run it again with --apply.`,
    );
    return undefined;
  }
  return prev;
}

/** Managed files: create, skip, update, keep, three-way merge, or a conflict (with the new
 *  version beside it as `<path>.flowbench-new`, or a backup under --force). */
function planManaged(ctx: DressCtx): void {
  const { opts, steps, lockFiles, cur } = ctx;
  for (const f of ctx.byPolicy('managed')) {
    const p = f.target;
    const now = cur(p);
    const inLock = ctx.prevFiles.get(p);
    const step = (action: DressAction, reason: string, content?: string): void => {
      steps.push({ path: p, action, policy: 'managed', reason, ...(content !== undefined ? { content, executable: f.executable } : {}) });
    };
    const record = () => lockFiles.push({ path: p, sha256: f.sha256, policy: 'managed', owner: ownerOf(p) });
    const keepOld = () => inLock && lockFiles.push(inLock);
    const conflict = (reason: string) => {
      if (opts.force) {
        step('backup', `${reason}; --force: your copy goes to ${p}${BAK_SUFFIX}, then it is replaced`, f.content);
        record();
        return;
      }
      if (opts.replace?.includes(p)) {
        step('update', `${reason}; you chose the harness's version: it replaces yours, which stays in git history`, f.content);
        record();
        return;
      }
      step('conflict', reason);
      keepOld();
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
      conflict(`a file of yours already exists here and this harness does not own it; its version goes beside it as ${p}${NEW_SUFFIX}: make yours match it, or dress with --force to replace yours (kept as ${p}${BAK_SUFFIX})`);
    } else if (sha256Hex(now) === inLock.sha256) {
      step('update', 'unchanged since the last dress; the harness has a new version', f.content);
      record();
    } else {
      const base = Object.hasOwn(ctx.target.base, p) ? ctx.target.base[p] : undefined;
      if (base === f.content) {
        step('keep', 'you edited this file and the harness version is unchanged; yours is kept');
        record();
      } else if (base === undefined) {
        conflict('you edited this file and its base copy is missing, so it cannot be merged');
      } else {
        const merged = merge3(now, base, f.content);
        if (merged === undefined) conflict('you edited this file and the harness changed the same lines');
        else {
          step('merge', 'you edited this file and the harness changed it too; both changes merged cleanly', merged);
          record();
        }
      }
    }
  }
}

/** Files gone from the new harness (deletes come from the lock): deleted when unchanged, else
 *  left as orphans; the legacy config.env is deleted once it moved. */
function planGone(ctx: DressCtx): void {
  const { steps, cur } = ctx;
  const payloadPaths = new Set(ctx.payload.map((f) => f.target));
  const configMoved = ctx.byPolicy('once').some((f) => f.target === CONFIG_PATH) && cur(CONFIG_PATH) === undefined;
  for (const old of ctx.prev?.files ?? []) {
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
}

/** The need picks (`use_<need>`) this dress was given that the repo's config.env holds otherwise. */
function changedPicks(text: string, set: Record<string, string> | undefined): string[] {
  return Object.keys(set ?? {}).filter((k) => k.startsWith('use_') && (envValue(text, k) ?? '') !== must(set, 'set')[k]);
}

/** Once files (config.env): written when missing (or moved from the legacy path), then yours;
 *  a key the harness now needs is added to config.env. */
function planOnce(ctx: DressCtx): void {
  const { opts, steps, lockFiles, cur } = ctx;
  for (const f of ctx.byPolicy('once')) {
    const p = f.target;
    const now = cur(p);
    const legacy = p === CONFIG_PATH && now === undefined ? cur(LEGACY_CONFIG_PATH) : undefined;
    if (legacy !== undefined) {
      steps.push({ path: p, action: 'create', policy: 'once', reason: `moved from ${LEGACY_CONFIG_PATH}, as it is; still yours`, content: legacy, executable: f.executable });
      lockFiles.push({ path: p, sha256: sha256Hex(legacy), policy: 'once', owner: ownerOf(p) });
    } else if (now === undefined) {
      const content = applySet(f.content, opts.set);
      steps.push({ path: p, action: 'create', policy: 'once', reason: 'new file; yours to edit from now on', content, executable: f.executable });
      lockFiles.push({ path: p, sha256: sha256Hex(content), policy: 'once', owner: ownerOf(p) });
    } else {
      // Yours: a dress never changes a line you have, but a value the new harness needs and your
      // file lacks is added, so preflight does not fail on a key the first dress never wrote.
      const more = p === CONFIG_PATH ? addMissingKeys(now, f.content, opts.set) : undefined;
      if (more) {
        const picks = changedPicks(more.content, opts.set);
        const content = picks.length ? applySet(more.content, Object.fromEntries(picks.map((k) => [k, must(must(opts.set, 'opts.set')[k], 'opts.set[k]')]))) : more.content;
        steps.push({ path: p, action: 'merge', policy: 'once', reason: `yours; adds ${more.added.join(', ')}, which the harness now needs`, content, executable: f.executable });
        lockFiles.push({ path: p, sha256: sha256Hex(content), policy: 'once', owner: ownerOf(p) });
      } else if (p === CONFIG_PATH && changedPicks(now, opts.set).length) {
        // a need's pick given on this dress (--use) is the person's own change to their file
        const keys = changedPicks(now, opts.set);
        const content = applySet(now, Object.fromEntries(keys.map((k) => [k, must(must(opts.set, 'opts.set')[k], 'opts.set[k]')])));
        steps.push({ path: p, action: 'merge', policy: 'once', reason: `yours; sets ${keys.join(', ')} as you asked`, content, executable: f.executable });
        lockFiles.push({ path: p, sha256: sha256Hex(content), policy: 'once', owner: ownerOf(p) });
      } else {
        steps.push({ path: p, action: 'keep', policy: 'once', reason: 'yours once written; never changed by a dress' });
        const old = ctx.prevFiles.get(p);
        if (old) lockFiles.push({ ...old, owner: ownerOf(p) });
      }
    }
  }
}

/** json-merge (settings.json, .codex/hooks.json, …) and md-block (CLAUDE.md, AGENTS.md): one
 *  entry per path, from the new harness or the old lock (a path only the old lock has is a merge
 *  to take back: a dropped target). Returns the lock's merges. */
function planMerges(ctx: DressCtx): DressMerge[] {
  const { target, steps, blockers, cur, byPolicy } = ctx;
  const merges: DressMerge[] = [];
  const prevMerges = new Map((ctx.prev?.merges ?? []).map((x) => [x.path, x]));
  const mergePaths = (policy: FilePolicy) => [...new Set([...byPolicy(policy).map((f) => f.target), ...[...prevMerges.values()].filter((x) => x.policy === policy).map((x) => x.path)])].sort();
  for (const p of mergePaths('json-merge')) {
    const old = prevMerges.get(p);
    const base = Object.hasOwn(target.base, p) ? target.base[p] : undefined;
    const m = planJson(p, byPolicy('json-merge').find((f) => f.target === p), cur(p), old?.policy === 'json-merge' ? old : undefined, steps, blockers, base);
    if (m.added.length || m.created) merges.push(m);
  }
  for (const p of mergePaths('md-block')) {
    const old = prevMerges.get(p);
    const m = planMdBlock(p, byPolicy('md-block').find((f) => f.target === p), cur(p), old?.policy === 'md-block' ? old : undefined, ctx.info.name, steps);
    if (m.block) merges.push(m);
  }
  return merges;
}

/** Lines files (.gitignore, .gitattributes): the lines the harness needs, appended. */
function planLineFiles(ctx: DressCtx): { gitignore: { added: string[]; created: boolean }; gitattributes: { added: string[]; created: boolean } } {
  const { steps, cur, prev } = ctx;
  const linesFor = (p: string) => ctx.byPolicy('lines').find((f) => f.target === p);
  const gitignore = planLines(GITIGNORE_PATH, linesFor(GITIGNORE_PATH), cur(GITIGNORE_PATH), prev?.gitignore, steps, 'already ignores everything the harness needs');
  const gitattributes = planLines(GITATTRIBUTES_PATH, linesFor(GITATTRIBUTES_PATH), cur(GITATTRIBUTES_PATH), prev?.gitattributes, steps, 'already has every line the harness needs');
  return { gitignore, gitattributes };
}

function planJson(
  path: string,
  f: FileEntry | undefined,
  now: string | undefined,
  prev: JsonMerge | undefined,
  steps: DressStep[],
  blockers: string[],
  before?: string,
): JsonMerge {
  const owner = ownerOf(path);
  const prevAdded: Addition[] = prev?.added ?? [];
  const keepPrev = (): JsonMerge => ({ path, policy: 'json-merge', owner, added: prevAdded, created: prev?.created ?? false });
  if (!f && !prevAdded.length) return { path, policy: 'json-merge', owner, added: [], created: false };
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
  // a named entry the repo already has that is not the harness's: neither is changed (WHOLE_ENTRIES)
  const whole = WHOLE_ENTRIES[path];
  const theirs = whole ? user[whole.key] : undefined;
  const mine = whole ? ours[whole.key] : undefined;
  if (whole && isObject(theirs) && isObject(mine)) {
    const clash = Object.keys(mine).filter((k) => Object.hasOwn(theirs, k) && !deepEqual(theirs[k], mine[k]));
    if (clash.length) {
      const names = clash.map((k) => `"${k}"`).join(', ');
      const one = clash.length === 1;
      blockers.push(
        `${path} already has ${one ? `a ${whole.what}` : `${whole.what}s`} named ${names} of yours, and ${one ? 'it is' : 'they are'} not what the harness defines under ${one ? 'that name' : 'those names'}: the agents meant to use the harness's would reach yours. Rename or remove yours, or make ${one ? 'it' : 'them'} the same, then dress again.`,
      );
      steps.push({ path, action: 'conflict', policy: 'json-merge', reason: `your ${whole.what}${one ? '' : 's'} ${names} differ${one ? 's' : ''} from the harness's` });
      return keepPrev();
    }
  }
  const added = mergeJson(user, ours);
  const created = (prev?.created ?? false) || (now === undefined && !!f);
  const all = [...kept, ...added];
  if (!f && created && Object.keys(user).length === 0) {
    // a dropped target's file that we created and that holds nothing else now
    steps.push({ path, action: 'delete', policy: 'json-merge', reason: 'the harness no longer merges into it, and it holds nothing else' });
    return { path, policy: 'json-merge', owner, added: [], created: false };
  }
  if (!added.length && !removed) {
    if (now !== undefined) steps.push({ path, action: 'skip', policy: 'json-merge', reason: 'already has every entry the harness needs' });
  } else {
    // taking a dropped target's entries out: the user's pre-dress bytes when nothing else changed
    const o = !f && before !== undefined ? parseObject(before) : undefined;
    const content = o?.ok && deepEqual(o.value, user) ? must(before, 'before') : stringifyLike(user, now);
    const what = `${added.length} entr${added.length === 1 ? 'y' : 'ies'} added${removed ? `, ${removed} old one${removed === 1 ? '' : 's'} removed` : ''}; your entries are kept`;
    steps.push({ path, action: now === undefined ? 'create' : 'update', policy: 'json-merge', reason: what, content });
  }
  return { path, policy: 'json-merge', owner, added: all, created: f ? created : false };
}

function planMdBlock(
  path: string,
  f: FileEntry | undefined,
  now: string | undefined,
  prev: MdMerge | undefined,
  harnessName: string,
  steps: DressStep[],
): MdMerge {
  const owner = ownerOf(path);
  if (!f) {
    if (prev?.block && now !== undefined && findBlock(now, prev.block)) {
      const rest = removeBlock(now, prev.block);
      if (prev.created && rest.trim() === '')
        steps.push({ path, action: 'delete', policy: 'md-block', reason: `the harness no longer has a ${path} block` });
      else steps.push({ path, action: 'update', policy: 'md-block', reason: `the harness no longer has a ${path} block; removed`, content: rest });
    }
    return { path, policy: 'md-block', owner, block: '', sha256: '', created: false };
  }
  const name = blockNameIn(f.content) ?? harnessName;
  const block = markedBlock(name, f.content);
  const next = upsertBlock(now, block, name);
  const created = now === undefined || (prev?.created ?? false);
  if (now === next) steps.push({ path, action: 'skip', policy: 'md-block', reason: 'the block is up to date' });
  else
    steps.push({
      path,
      action: now === undefined ? 'create' : 'update',
      policy: 'md-block',
      reason: now === undefined ? 'new file with the harness block' : findBlock(now, name) ? 'block replaced; the rest of the file is yours and kept' : 'block appended; the rest of the file is kept',
      content: next,
    });
  return { path, policy: 'md-block', owner, block: name, sha256: sha256Hex(block), created };
}

/** Lines appended to `path` if absent (.gitignore, .gitattributes); the user's own lines are
 *  never changed. `prev` = what earlier dresses added there. */
function planLines(
  path: string,
  f: FileEntry | undefined,
  now: string | undefined,
  prev: { added: string[]; created: boolean } | undefined,
  steps: DressStep[],
  upToDate: string,
): { added: string[]; created: boolean } {
  const have = new Set((now ?? '').split('\n'));
  const keptPrev = (prev?.added ?? []).filter((l) => have.has(l));
  const created = (prev?.created ?? false) || (now === undefined && !!f);
  if (!f) return { added: keptPrev, created: prev?.created ?? false };
  const missing = missingLines(now, linesOf(f.content));
  if (!missing.length) {
    if (now !== undefined) steps.push({ path, action: 'skip', policy: 'lines', reason: upToDate });
  } else
    steps.push({
      path,
      action: now === undefined ? 'create' : 'update',
      policy: 'lines',
      reason: `${missing.length} line${missing.length === 1 ? '' : 's'} appended: ${missing.join(path === GITIGNORE_PATH ? ' ' : '; ')}`,
      content: appendLines(now, missing),
    });
  return { added: [...keptPrev, ...missing.filter((l) => !keptPrev.includes(l))], created };
}

/* ════════════════════════════ undress ════════════════════════════ */

/** Reverse a dress from the lock. `plan.lock` is the lock being removed. */
export function planUndress(target: TargetSnapshot, opts: DressOptions = {}): DressPlan {
  const lock = target.lock ? normalizeLock(target.lock) : undefined;
  const steps: DressStep[] = [];
  const blockers: string[] = [];
  const cur = (p: string) => (Object.hasOwn(target.files, p) ? target.files[p] : undefined);
  if (!lock) {
    blockers.push(`This repo is not dressed: ${LOCK_PATH} is missing, so there is nothing to undo.`);
    const empty: DressLock = {
      format: LOCK_FORMAT,
      harness: { name: '', version: '', hash: '', sourceHash: '', compilerVersion: '', kitVersion: '' },
      files: [],
      merges: [],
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

  for (const mg of lock.merges) {
    const s = cur(mg.path);
    if (s === undefined) continue;
    if (mg.policy === 'md-block') {
      if (!mg.block || !findBlock(s, mg.block)) continue;
      const rest = removeBlock(s, mg.block);
      if (mg.created && rest.trim() === '') steps.push({ path: mg.path, action: 'delete', policy: 'md-block', reason: 'created by the harness and holds nothing else' });
      else steps.push({ path: mg.path, action: 'update', policy: 'md-block', reason: 'harness block removed; the rest is kept', content: rest });
      continue;
    }
    if (!mg.added.length) continue;
    const parsed = parseObject(s);
    if (!parsed.ok) {
      blockers.push(`${mg.path} is not valid JSON (${parsed.error}). Fix it, then undress again.`);
      steps.push({ path: mg.path, action: 'conflict', policy: 'json-merge', reason: 'not valid JSON, so our entries cannot be removed' });
      continue;
    }
    const v = parsed.value;
    let n = 0;
    for (const a of [...mg.added].reverse()) if (removeAddition(v, a)) n++;
    if (mg.created && Object.keys(v).length === 0)
      steps.push({ path: mg.path, action: 'delete', policy: 'json-merge', reason: 'created by the harness and holds nothing else' });
    else if (n) {
      // the user's original bytes when nothing else changed, so the format comes back too
      const orig = Object.hasOwn(target.base, mg.path) ? target.base[mg.path] : undefined;
      const o = orig === undefined ? undefined : parseObject(orig);
      const content = o?.ok && deepEqual(o.value, v) ? must(orig, 'orig') : stringifyLike(v, s);
      steps.push({ path: mg.path, action: 'update', policy: 'json-merge', reason: `${n} harness entr${n === 1 ? 'y' : 'ies'} removed; yours are kept`, content });
    }
  }

  for (const [path, rec] of [[GITIGNORE_PATH, lock.gitignore], [GITATTRIBUTES_PATH, lock.gitattributes]] as const) {
    const now = cur(path);
    if (now === undefined || !rec?.added.length) continue;
    const rest = removeLines(now, rec.added);
    if (rec.created && rest.trim() === '')
      steps.push({ path, action: 'delete', policy: 'lines', reason: 'created by the harness and holds nothing else' });
    else if (rest !== now) steps.push({ path, action: 'update', policy: 'lines', reason: 'harness lines removed', content: rest });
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
    const byTarget = new Map(harness.files.filter((f) => f.policy === 'managed' && f.target).map((f) => [must(f.target, 'f.target'), f]));
    for (const l of plan.lock.files) {
      if (l.policy !== 'managed') continue;
      keep.add(l.path);
      const f = byTarget.get(l.path);
      if (f && f.sha256 === l.sha256 && target.base[l.path] !== f.content) write[l.path] = f.content;
    }
  }
  // the pre-dress bytes of each JSON file we merge into: written by the first dress that
  // changes it, kept while dressed
  const before = target.lock ? normalizeLock(target.lock).merges : [];
  for (const mg of harness ? (plan.lock.merges ?? []) : []) {
    if (mg.policy !== 'json-merge' || !mg.added.length) continue;
    const sp = mg.path;
    const now = Object.hasOwn(target.files, sp) ? target.files[sp] : undefined;
    const changes = plan.steps.some((s) => s.path === sp && s.action === 'update');
    const had = before.some((b) => b.path === sp && b.policy === 'json-merge' && b.added.length);
    if (Object.hasOwn(target.base, sp)) keep.add(sp);
    else if (now !== undefined && changes && !had) {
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

/** Every path a dress or undress may read besides the harness's own targets. */
export function extraPathsToRead(lock?: DressLock): string[] {
  return [SETTINGS_PATH, CLAUDE_MD_PATH, AGENTS_MD_PATH, GITIGNORE_PATH, GITATTRIBUTES_PATH, ...mergePathsOf(lock)];
}

/** True when a plan writes or removes nothing at all (idempotent re-dress). */
export function planIsNoop(plan: DressPlan, target: TargetSnapshot, harness?: FileTree): boolean {
  if (plan.steps.some((s) => WRITES.has(s.action))) return false;
  const b = baseCopies(harness, target, plan);
  return !Object.keys(b.write).length && !b.remove.length && !lockChanged(plan, target);
}
