/**
 * Where a run's files are: its own checkout (its worktree, else the repo) and the run folder in
 * the repo's main checkout. Readers of outputs, attempt-numbered paths, folder listings and the
 * file route; nothing here changes a run.
 */
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import type { Manifest } from '@flowbench/schema';
import { inside, realPath } from '../paths.js';
import { RunError, readManifest } from './common.js';
import { listItems, listOf } from './copies.js';
import { runDirOf } from './fb.js';
import { git } from './git.js';
import type { FileListing, RunRecord, StepRow } from './types.js';

export const MAX_FILE = 256 * 1024;
export const MAX_LIST = 500;

/** The run's checkout: its own worktree (`dir`, set by launches since run worktrees), else the repo (older records). */
export const dirOf = (r: Pick<RunRecord, 'folder' | 'dir'>): string => r.dir ?? r.folder;

/** Where fb.sh runs for a run: its worktree while it exists, else the repo (fb.sh finds the run there too). */
export const fbAt = (r: RunRecord): string => (r.dir && existsSync(r.dir) ? r.dir : r.folder);

/** A run that works in the repo's own checkout (started before run worktrees): one turn per repo at a time. */
export const inRepo = (r: RunRecord): boolean => !r.dir || r.dir === r.folder;

/** The manifest the run works with: its own checkout's (a run keeps the harness it started with, or
 *  the one it continued on), else the repo's (older runs without a worktree). */
export const runManifest = (r: Pick<RunRecord, 'folder' | 'dir'>): Manifest | undefined => (r.dir && r.dir !== r.folder && existsSync(r.dir) ? readManifest(r.dir) : undefined) ?? readManifest(r.folder);

/** The items of a dispatched block's list as the run has it now (its own checkout first, then the repo). */
export function listNow(r: Pick<RunRecord, 'folder' | 'dir' | 'runId'>, m: Manifest, blockKey: string): string[] | undefined {
  const l = listOf(m, blockKey);
  if (!l) return undefined;
  const rel = l.path.replaceAll('{run}', r.runId);
  for (const base of [r.folder, r.dir]) {
    if (!base) continue;
    try {
      return listItems(readFileSync(join(base, rel), 'utf8'), l.re);
    } catch {
      /* not there */
    }
  }
  return undefined;
}

/**
 * Which of a step's outputs the run has written: a file in the run folder that exists, or a file
 * elsewhere changed since the run began (one that was there before is not this run's yet).
 */
export function withMade(r: Pick<RunRecord, 'folder' | 'dir' | 'startedAt'>, steps: StepRow[], cwdOf?: (key: string) => string | undefined): StepRow[] {
  const since = Date.parse(r.startedAt) - 1000;
  const written = (p: string, own?: string): boolean => {
    for (const base of new Set([...(own ? [own] : []), dirOf(r), r.folder])) {
      try {
        const st = statSync(join(base, p));
        if (st.isFile() && (/^\.work[\\/]/.test(p) || st.mtimeMs >= since)) return true;
      } catch {
        /* not there */
      }
    }
    return false;
  };
  return steps.map((s) => {
    if (!s.outputs?.length) return s;
    // where its agent worked (its own worktree) first: work not merged yet is there
    const own = cwdOf?.(s.key);
    const all = s.outputs.map((p) => attemptOf([...(own ? [own] : []), dirOf(r), r.folder], p));
    const made = all.filter((p) => written(p, own));
    // a check writes its report when it fails: one that passed owes nothing
    const outputs = s.kind === 'check' && s.status === 'done' ? made : all;
    return { ...s, outputs, made };
  });
}

/**
 * A path numbered per attempt (`recut-{attempt}.md`, which `fb.sh next-path` numbers) names its
 * latest attempt on disk, or attempt 1 before any was written, never the bare `{attempt}`.
 */
export function attemptOf(bases: string[], p: string): string {
  const tag = /\{attempt\}|<attempt>/;
  if (!tag.test(p)) return p;
  const slash = p.lastIndexOf('/');
  const dir = slash < 0 ? '' : p.slice(0, slash);
  const name = p.slice(slash + 1);
  const [pre = '', post = ''] = name.split(tag);
  let n = 0;
  for (const base of new Set(bases)) {
    let files: string[] = [];
    try {
      files = readdirSync(join(base, dir));
    } catch {
      continue;
    }
    for (const f of files) {
      if (!f.startsWith(pre) || !f.endsWith(post)) continue;
      const mid = f.slice(pre.length, f.length - post.length);
      if (/^\d+$/.test(mid)) n = Math.max(n, Number(mid));
    }
  }
  return p.replace(new RegExp(tag.source, 'g'), String(n || 1));
}

/** The run worktree fb.sh named on its `DIR` line, when it is inside the repo; else where fb.sh makes it. */
export function runWorktree(folder: string, runId: string, said?: string): string {
  const want = join(folder, '.work', 'run-wt', runId);
  if (!said) return existsSync(want) ? want : folder;
  const real = realPath(said);
  return existsSync(real) && inside(realPath(folder), real) ? real : existsSync(want) ? want : folder;
}

/** The files under `abs` (recursive, sorted), repo-relative to `root`; .git and links that leave the folder left out. */
export function listFolder(root: string, abs: string): FileListing['files'] {
  const out: FileListing['files'] = [];
  const walk = (dir: string) => {
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const n of names) {
      if (out.length >= MAX_LIST) return;
      if (n.toLowerCase() === '.git') continue;
      const p = join(dir, n);
      let st;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      if (!inside(root, realPath(p))) continue;
      if (st.isDirectory()) walk(p);
      else if (st.isFile()) out.push({ path: relative(root, p).split(sep).join('/'), size: st.size, mtime: st.mtime.toISOString() });
    }
  };
  walk(abs);
  return out;
}

/** Undo a `run-start` whose run never began: its worktree, its branch, its run folder. */
export function discardNew(folder: string, runId: string, runDir: string): void {
  if (runDir !== folder) git(folder, ['worktree', 'remove', '--force', runDir]);
  git(folder, ['branch', '-D', `flowbench/${runId}`]);
  rmSync(runDirOf(folder, runId), { recursive: true, force: true });
}

/** A file inside the run's checkout as text, or a folder inside it as a listing (design §3.4). The
 *  run folder (`.work/…`) lives in the repo's main checkout, so a `.work/` path the run's worktree
 *  does not have is read from there. */
export function runFile(r: RunRecord, path: unknown): string | FileListing {
  if (typeof path !== 'string' || !path || isAbsolute(path) || /^[A-Za-z]:/.test(path) || path.split(/[\\/]/).some((p) => p === '..' || p.toLowerCase() === '.git')) {
    throw new RunError(400, 'Give a path inside the folder (no "..", not absolute, not under .git).');
  }
  let base = dirOf(r);
  if (base !== r.folder && (!existsSync(base) || (/^\.work[\\/]/.test(path) && !existsSync(join(base, path))))) base = r.folder;
  const root = realPath(base);
  const abs = realPath(join(base, path));
  if (!inside(root, abs)) throw new RunError(400, 'That file is outside the folder.');
  if (!existsSync(abs)) throw new RunError(404, 'There is no such file.');
  const st = statSync(abs);
  if (st.isDirectory()) return { ok: true, dir: true, files: listFolder(root, abs) };
  if (!st.isFile()) throw new RunError(404, 'There is no such file.');
  const buf = Buffer.alloc(Math.min(MAX_FILE, st.size));
  const fd = openSync(abs, 'r');
  try {
    readSync(fd, buf, 0, buf.length, 0);
  } finally {
    closeSync(fd);
  }
  return buf.toString('utf8');
}
