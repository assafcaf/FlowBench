/**
 * The node fs adapter around core's pure dress planner: read a harness folder into a FileTree,
 * read a target repo into a TargetSnapshot, and apply a DressPlan (temp file + rename for each
 * write, base copies, the lock last). Bundled into bin/dress.mjs; nothing else imports it.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  BAK_SUFFIX,
  BASE_DIR,
  LEGACY_BASE_DIR,
  LEGACY_BASE_DIR_03,
  LEGACY_LOCK_PATH,
  LOCK_PATH,
  NEW_SUFFIX,
  baseCopies,
  extraPathsToRead,
  isLockFormat,
  policyOf,
  targetOf,
  baseKeyOf,
  basePath,
  lockChanged,
  sha256Hex,
} from '@flowbench/core';
import { type DressLock, type DressPlan, type FileEntry, type FileTree, type TargetSnapshot } from '@flowbench/schema';

/* ───────────── harness folder → FileTree ───────────── */

export { targetOf, policyOf };

const SKIP_DIRS = new Set(['.git', 'node_modules']);

function walk(root: string, rel = ''): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(root, rel)).sort()) {
    const r = rel ? `${rel}/${name}` : name;
    const st = lstatSync(join(root, r));
    if (st.isDirectory()) {
      if (!SKIP_DIRS.has(name)) out.push(...walk(root, r));
    } else if (st.isFile()) out.push(r);
  }
  return out;
}

const readText = (p: string): string => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

interface BundledFiles {
  files?: Array<{ path?: unknown; executable?: unknown }>;
  name?: unknown;
}

/**
 * Which files of a compiled harness are executable, decided from the harness itself with the
 * compiler's own rule, not from the file system (a Windows checkout or a zip keeps no exec bit):
 * the Library files harness.json marks executable, the compiled scripts, and the kit's `.sh`
 * files. Everything else (bin/dress.mjs too, though it starts with "#!") is 644.
 */
export function executablesOf(files: ReadonlyArray<{ path: string; content: string }>): Set<string> {
  const out = new Set<string>();
  const authored = new Map<string, boolean>();
  const src = files.find((f) => f.path === 'harness.json');
  if (src) {
    try {
      const h = JSON.parse(src.content) as { harness?: { namespace?: unknown }; library?: { agents?: BundledFiles[]; skills?: BundledFiles[] } };
      const ns = typeof h.harness?.namespace === 'string' ? h.harness.namespace : '';
      const add = (dir: string, es: BundledFiles[] | undefined) => {
        for (const e of es ?? []) for (const f of e.files ?? []) if (typeof f.path === 'string') authored.set(`${dir}/${String(e.name)}/${f.path}`, f.executable === true);
      };
      add('payload/flowbench/files', h.library?.agents);
      for (const e of h.library?.skills ?? []) for (const f of e.files ?? []) if (typeof f.path === 'string') authored.set(`payload/claude/skills/${ns}${String(e.name)}/${f.path}`, f.executable === true);
    } catch {
      // not JSON: readHarness reports the lock; fall back to the path rules
    }
  }
  for (const f of files) {
    const a = authored.get(f.path);
    if (a !== undefined ? a : f.path.startsWith('payload/flowbench/scripts/') || f.path.endsWith('.sh')) out.add(f.path);
  }
  return out;
}

/** Executable: the file mode on POSIX; on Windows (no modes) what the harness says (executablesOf). */
function isExecutable(abs: string, path: string, exe: Set<string>): boolean {
  if (process.platform === 'win32') return exe.has(path);
  return (statSync(abs).mode & 0o111) !== 0;
}

export function readHarness(dir: string): FileTree {
  const texts = walk(dir).map((path) => ({ path, content: readText(join(dir, path)) }));
  const exe = executablesOf(texts);
  const files: FileEntry[] = texts.map(({ path, content }) => {
    const abs = join(dir, path);
    const target = targetOf(path);
    return {
      path,
      ...(target ? { target } : {}),
      content,
      executable: isExecutable(abs, path, exe),
      policy: policyOf(path),
      lines: [],
      sources: [],
      sha256: sha256Hex(content),
    };
  });
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  if (!files.some((f) => f.path === 'harness.lock.json'))
    throw new Error(`${dir} is not a compiled harness: harness.lock.json is missing.`);
  let sourceHash = '';
  try {
    const lock = JSON.parse(files.find((f) => f.path === 'harness.lock.json')!.content) as { sourceHash?: unknown };
    if (typeof lock.sourceHash === 'string') sourceHash = lock.sourceHash;
  } catch {
    throw new Error(`${dir}/harness.lock.json is not valid JSON.`);
  }
  const hash = sha256Hex(files.map((f) => `${f.path}\0${f.executable ? 755 : 644}\0${f.sha256}\n`).join(''));
  return { files, hash, sourceHash };
}

/* ───────────── target repo → TargetSnapshot ───────────── */

/**
 * Flags for a git call that only reads a checkout's state (status). `--no-optional-locks`: it never
 * rewrites the index, so it neither races a run's own git in that checkout nor ping-pongs stat data
 * with another git that shares the checkout. `core.checkStat=minimal` + `core.trustctime=false`:
 * a file counts as unchanged when its size and mtime seconds match the index, so a checkout whose
 * index another OS wrote (a Windows clone bind-mounted into a Linux container, where inode, owner,
 * device and ctime always differ) is not re-read file by file on every look. git documents both for
 * exactly that case (git-config: core.checkStat, core.trustctime). Racy entries are still compared
 * by content, and a commit or a checkout uses plain git.
 */
export const GIT_READ: readonly string[] = ['--no-optional-locks', '-c', 'core.checkStat=minimal', '-c', 'core.trustctime=false'];

function git(cwd: string, args: string[]): string | undefined {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return undefined;
  }
}

function gitState(target: string): TargetSnapshot['git'] {
  if (git(target, ['rev-parse', '--is-inside-work-tree'])?.trim() !== 'true') return { isRepo: false, dirtyPaths: [] };
  const prefix = (git(target, ['rev-parse', '--show-prefix']) ?? '').trim();
  const raw = git(target, [...GIT_READ, 'status', '--porcelain=v1', '-z', '--untracked-files=all']) ?? '';
  const parts = raw.split('\0');
  const dirty: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i]!;
    if (e.length < 4) continue;
    const xy = e.slice(0, 2);
    const p = e.slice(3);
    if (xy[0] === 'R' || xy[0] === 'C') i++; // the next part is the old path
    if (!prefix) dirty.push(p);
    else if (p.startsWith(prefix)) dirty.push(p.slice(prefix.length));
  }
  return { isRepo: true, dirtyPaths: dirty.sort() };
}

function readIf(abs: string): string | undefined {
  try {
    return statSync(abs).isFile() ? readText(abs) : undefined;
  } catch {
    return undefined;
  }
}

/** The lock: `.flowbench/lock.json`, else where kit 0.3 kept it (`.claude/flowbench.lock.json`). */
function readLock(target: string): { lock: DressLock; path: string } | undefined {
  for (const path of [LOCK_PATH, LEGACY_LOCK_PATH]) {
    const text = readIf(join(target, path));
    if (text === undefined) continue;
    try {
      const v = JSON.parse(text) as DressLock;
      if (v && isLockFormat(v.format)) return { lock: v, path };
    } catch {
      /* not JSON: try the next place */
    }
  }
  return undefined;
}

/** Every path the harness or the lock names, plus settings.json, CLAUDE.md, .gitignore,
 *  .gitattributes and the `.flowbench-new` companions; and every base copy. */
export function readTarget(target: string, harness?: FileTree): TargetSnapshot {
  const found = readLock(target);
  const lock = found?.lock;
  const paths = new Set<string>(extraPathsToRead(lock));
  for (const f of harness?.files ?? []) {
    if (f.policy === 'harness-only' || !f.target) continue;
    paths.add(f.target);
    if (f.policy === 'managed') paths.add(f.target + NEW_SUFFIX);
  }
  for (const f of lock?.files ?? []) paths.add(f.path);
  const files: Record<string, string> = {};
  for (const p of [...paths].sort()) {
    const c = readIf(join(target, p));
    if (c !== undefined) files[p] = c;
  }
  // base copies: `.flowbench/base/<path>.base`; a dress before kit 0.2.0 kept them as
  // `.claude/flowbench.base/<path>` (read here, removed by the next apply)
  const base: Record<string, string> = {};
  const legacyRoot = join(target, LEGACY_BASE_DIR);
  if (existsSync(legacyRoot)) for (const p of walk(legacyRoot)) base[p] = readText(join(legacyRoot, p));
  // kit 0.3 kept `<path>.base` copies in `.claude/flowbench/base/`; the current place wins
  for (const dir of [LEGACY_BASE_DIR_03, BASE_DIR]) {
    const baseRoot = join(target, dir);
    if (existsSync(baseRoot))
      for (const rel of walk(baseRoot)) {
        const p = baseKeyOf(rel);
        if (p !== undefined) base[p] = readText(join(baseRoot, rel));
      }
  }
  return { ...(found ? { lock: found.lock, lockPath: found.path } : {}), files, base, git: gitState(target) };
}

/** True when the target still has base copies in the pre-0.2.0 place, so an apply is due even
 *  when the plan writes nothing else. */
export function hasLegacyBase(target: string): boolean {
  return [LEGACY_BASE_DIR, LEGACY_BASE_DIR_03, LEGACY_LOCK_PATH].some((p) => existsSync(join(target, p)));
}

/* ───────────── apply ───────────── */

function writeAtomic(abs: string, content: string, mode?: number): void {
  mkdirSync(dirname(abs), { recursive: true });
  const tmp = `${abs}.flowbench-tmp-${process.pid}`;
  writeFileSync(tmp, content);
  if (mode !== undefined) chmodSync(tmp, mode);
  else if (existsSync(abs)) chmodSync(tmp, statSync(abs).mode & 0o777);
  renameSync(tmp, abs);
}

/** Remove now-empty folders from `rel`'s parent up to (not including) the target root. */
function pruneDirs(target: string, rel: string): void {
  let d = dirname(rel);
  while (d && d !== '.' && d !== '/') {
    const abs = join(target, d);
    try {
      if (readdirSync(abs).length) return;
      rmdirSync(abs);
    } catch {
      return;
    }
    d = dirname(d);
  }
}

/** Apply a plan with no blockers: steps, then base copies, then the lock (written last; an
 *  undress removes it last). Returns the target paths written or removed. */
export function applyPlan(target: string, plan: DressPlan, snapshot: TargetSnapshot, harness: FileTree | undefined): string[] {
  if (plan.blockers.length) throw new Error('The plan has blockers; nothing was written.');
  const touched: string[] = [];
  const removed: string[] = [];
  const modeOf = (exe: boolean | undefined) => (exe === undefined ? undefined : exe ? 0o755 : 0o644);
  for (const s of plan.steps) {
    const abs = join(target, s.path);
    if (s.action === 'backup') {
      if (existsSync(abs)) writeAtomic(abs + BAK_SUFFIX, readFileSync(abs, 'utf8'));
      if (s.content === undefined) {
        rmSync(abs, { force: true });
        removed.push(s.path);
      } else writeAtomic(abs, s.content, modeOf(s.executable));
      touched.push(s.path);
    } else if (s.action === 'delete') {
      rmSync(abs, { force: true });
      removed.push(s.path);
      touched.push(s.path);
    } else if ((s.action === 'create' || s.action === 'update' || s.action === 'merge') && s.content !== undefined) {
      writeAtomic(abs, s.content, s.policy === 'managed' || s.policy === 'once' || !existsSync(abs) ? modeOf(s.executable ?? false) : undefined);
      touched.push(s.path);
    }
  }
  const b = baseCopies(harness, snapshot, plan);
  for (const dir of [LEGACY_BASE_DIR, LEGACY_BASE_DIR_03]) {
    const legacy = join(target, dir);
    if (!existsSync(legacy)) continue;
    // move every kept legacy copy to its new place (baseCopies only writes what changed)
    for (const rel of walk(legacy)) {
      const p = dir === LEGACY_BASE_DIR ? rel : baseKeyOf(rel);
      if (p === undefined || b.remove.includes(p) || Object.hasOwn(b.write, p) || !harness) continue;
      writeAtomic(join(target, basePath(p)), readText(join(legacy, rel)), 0o644);
    }
    rmSync(legacy, { recursive: true, force: true });
    removed.push(dir.slice(0, -1)); // prunes .claude (and .claude/flowbench) when nothing else is left
  }
  if (existsSync(join(target, LEGACY_LOCK_PATH))) {
    rmSync(join(target, LEGACY_LOCK_PATH), { force: true });
    removed.push(LEGACY_LOCK_PATH);
  }
  for (const [p, c] of Object.entries(b.write)) writeAtomic(join(target, basePath(p)), c, 0o644);
  for (const p of b.remove) {
    rmSync(join(target, basePath(p)), { force: true });
    removed.push(basePath(p));
  }
  if (harness) {
    if (lockChanged(plan, snapshot)) {
      writeAtomic(join(target, LOCK_PATH), JSON.stringify(plan.lock, null, 2) + '\n', 0o644);
      touched.push(LOCK_PATH);
    }
  } else {
    rmSync(join(target, LOCK_PATH), { force: true });
    removed.push(LOCK_PATH);
    touched.push(LOCK_PATH);
  }
  for (const p of removed) pruneDirs(target, p);
  return touched;
}
