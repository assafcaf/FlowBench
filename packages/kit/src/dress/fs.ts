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
  CLAUDE_MD_PATH,
  GITIGNORE_PATH,
  LEGACY_BASE_DIR,
  LOCK_PATH,
  NEW_SUFFIX,
  SETTINGS_PATH,
  baseCopies,
  baseKeyOf,
  basePath,
  lockChanged,
  sha256Hex,
} from '@flowbench/core';
import { LOCK_FORMAT, type DressLock, type DressPlan, type FileEntry, type FilePolicy, type FileTree, type TargetSnapshot } from '@flowbench/schema';

/* ───────────── harness folder → FileTree ───────────── */

/** Where a payload file lands in the target (same table as core's compile/files.ts). */
export function targetOf(path: string): string | undefined {
  if (path.startsWith('payload/claude/')) return '.claude/' + path.slice('payload/claude/'.length);
  return (
    {
      'payload/settings.json': SETTINGS_PATH,
      'payload/claude-md-block.md': CLAUDE_MD_PATH,
      'payload/gitignore.lines': GITIGNORE_PATH,
      'payload/config.env': '.claude/flowbench/config.env',
    } as Record<string, string>
  )[path];
}

export function policyOf(path: string): FilePolicy {
  if (path.startsWith('payload/claude/')) return 'managed';
  return (
    ({
      'payload/settings.json': 'json-merge',
      'payload/claude-md-block.md': 'md-block',
      'payload/gitignore.lines': 'lines',
      'payload/config.env': 'once',
    }) as Record<string, FilePolicy>
  )[path] ?? 'harness-only';
}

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

/** Executable: the file mode on POSIX; on Windows (no modes) a file that starts with "#!". */
function isExecutable(abs: string, content: string): boolean {
  if (process.platform === 'win32') return content.startsWith('#!');
  return (statSync(abs).mode & 0o111) !== 0;
}

export function readHarness(dir: string): FileTree {
  const files: FileEntry[] = walk(dir).map((path) => {
    const abs = join(dir, path);
    const content = readText(abs);
    const target = targetOf(path);
    return {
      path,
      ...(target ? { target } : {}),
      content,
      executable: isExecutable(abs, content),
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
  const raw = git(target, ['status', '--porcelain=v1', '-z', '--untracked-files=all']) ?? '';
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

function readLock(target: string): DressLock | undefined {
  const text = readIf(join(target, LOCK_PATH));
  if (text === undefined) return undefined;
  try {
    const v = JSON.parse(text) as DressLock;
    return v && v.format === LOCK_FORMAT ? v : undefined;
  } catch {
    return undefined;
  }
}

/** Every path the harness or the lock names, plus settings.json, CLAUDE.md, .gitignore and
 *  the `.flowbench-new` companions; and every base copy. */
export function readTarget(target: string, harness?: FileTree): TargetSnapshot {
  const lock = readLock(target);
  const paths = new Set<string>([SETTINGS_PATH, CLAUDE_MD_PATH, GITIGNORE_PATH]);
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
  // base copies: `.claude/flowbench/base/<path>.base`; a dress before kit 0.2.0 kept them as
  // `.claude/flowbench.base/<path>` (read here, removed by the next apply)
  const base: Record<string, string> = {};
  const legacyRoot = join(target, LEGACY_BASE_DIR);
  if (existsSync(legacyRoot)) for (const p of walk(legacyRoot)) base[p] = readText(join(legacyRoot, p));
  const baseRoot = join(target, BASE_DIR);
  if (existsSync(baseRoot))
    for (const rel of walk(baseRoot)) {
      const p = baseKeyOf(rel);
      if (p !== undefined) base[p] = readText(join(baseRoot, rel));
    }
  return { ...(lock ? { lock } : {}), files, base, git: gitState(target) };
}

/** True when the target still has base copies in the pre-0.2.0 place, so an apply is due even
 *  when the plan writes nothing else. */
export function hasLegacyBase(target: string): boolean {
  return existsSync(join(target, LEGACY_BASE_DIR));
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
  const legacy = join(target, LEGACY_BASE_DIR);
  if (existsSync(legacy)) {
    // move every kept legacy copy to its new place (baseCopies only writes what changed)
    for (const p of walk(legacy)) {
      if (b.remove.includes(p) || Object.hasOwn(b.write, p)) continue;
      writeAtomic(join(target, basePath(p)), readText(join(legacy, p)), 0o644);
    }
    rmSync(legacy, { recursive: true, force: true });
    removed.push(LEGACY_BASE_DIR.slice(0, -1)); // prunes .claude when nothing else is left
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
