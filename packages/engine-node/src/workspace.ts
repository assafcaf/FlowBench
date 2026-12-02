/**
 * The workspace worker: files and git for one run, one git move at a time (docs/engine-spec.md §5).
 *
 * A run has two places: the repo's main checkout (`folder`), which holds the run's own files under
 * `.work/runs/<run>/`, and the run checkout (`checkout`) on the run branch, where its work lands.
 * An agent in a worktree works in its own folder; a run file is always read and written in
 * `folder`, wherever the agent works.
 *
 * Nothing here guesses: a git command that fails, a file that cannot be read for any reason but
 * its absence, or a folder that is not there, is an error naming what failed (standard R6).
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { EffectInput, EffectResult } from '@flowbench/contracts';

export interface RunPlace {
  runId: string;
  /** The repo's main checkout: run files live in `.work/runs/<run>/` here. */
  folder: string;
  /** The run checkout, on the run branch. */
  checkout: string;
  /** The commit the run branch started from: what the run committed is counted from here. */
  base: string;
}

/** The longest one git command may take (bound, docs/assumptions.md W9). */
export const GIT_TIMEOUT_MS = 120_000;

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Run git; its exit code and output. A git that cannot start, or runs past its time, is an error. */
export function git(cwd: string, args: readonly string[]): GitResult {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, timeout: GIT_TIMEOUT_MS });
  if (r.error) throw new Error(`git ${args[0] ?? ''} could not run in ${cwd}: ${r.error.message}`);
  if (r.status === null) throw new Error(`git ${args[0] ?? ''} in ${cwd} was ended by ${r.signal ?? 'a signal'} (it may have run past ${String(GIT_TIMEOUT_MS / 1000)} s).`);
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

const lastLine = (t: string) => t.trim().split(/\r?\n/).at(-1) ?? '';

/** Git, which must succeed: its output, or an error with what git said. */
function gitOk(cwd: string, args: readonly string[], what: string): string {
  const r = git(cwd, args);
  if (r.code !== 0) throw new Error(`${what}: ${lastLine(r.stderr) || lastLine(r.stdout) || `git exited ${String(r.code)}`}`);
  return r.stdout;
}

/** Whether a file-system error means only "not there" (the one error that is an answer, not a failure). */
const absent = (e: unknown): boolean => e instanceof Error && 'code' in e && (e.code === 'ENOENT' || e.code === 'ENOTDIR');

/**
 * The items of a list file (assumption W6): a JSON array when the file is one, else the lines
 * that match `match`, else markdown list lines. A `match` that is not a valid regular expression
 * is an error, never ignored.
 */
export function itemsIn(text: string, match?: string): string[] {
  const t = text.trim();
  if (match === undefined && t.startsWith('[')) {
    let a: unknown;
    try {
      a = JSON.parse(t);
    } catch {
      a = undefined; // a list that starts with "[" but is not JSON is read as lines
    }
    if (Array.isArray(a)) return a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x)));
  }
  let rx = /^\s*(?:[-*+]|\d+[.)])\s+\S/;
  if (match !== undefined) {
    try {
      rx = new RegExp(match);
    } catch (e) {
      throw new Error(`The item pattern ${match} is not a valid regular expression: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return text
    .split(/\r?\n/)
    .filter((l) => rx.test(l))
    .map((l) => l.trim());
}

/** A file's content hash; null when it is not there or empty (assumption E4: an empty file is not written work). */
export function hashOf(abs: string): string | null {
  try {
    const st = statSync(abs);
    if (!st.isFile() || st.size === 0) return null;
    return createHash('sha256').update(readFileSync(abs)).digest('hex');
  } catch (e) {
    if (absent(e)) return null;
    throw e;
  }
}

/**
 * Commit everything in a folder (the engine never asks an agent to commit) and say its branch.
 * Commits are the repository's own: its configured identity. With none, git's error is the answer.
 */
export function commitAll(dir: string, message: string): string | null {
  gitOk(dir, ['add', '-A'], `Could not stage the work in ${dir}`);
  const staged = git(dir, ['diff', '--cached', '--quiet']);
  if (staged.code === 1) gitOk(dir, ['commit', '-q', '-m', message], `Could not commit in ${dir}`);
  else if (staged.code !== 0) throw new Error(`Could not read what is staged in ${dir}: ${lastLine(staged.stderr)}`);
  const b = gitOk(dir, ['rev-parse', '--abbrev-ref', 'HEAD'], `Could not read the branch of ${dir}`).trim();
  return b && b !== 'HEAD' ? b : null;
}

export class Workspace {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(readonly place: RunPlace) {
    for (const [what, dir] of [
      ['main checkout', place.folder],
      ['run checkout', place.checkout],
    ] as const)
      if (!existsSync(dir)) throw new Error(`The run's ${what} ${dir} is not there.`);
  }

  /** The run's own files, as a path prefix in plans and briefs. */
  get runRel(): string {
    return `.work/runs/${this.place.runId}/`;
  }

  get runDir(): string {
    return join(this.place.folder, '.work', 'runs', this.place.runId);
  }

  /** Where a plan path is: a run file in the main checkout, anything else where the work happens. Never outside them. */
  where(p: string, cwd?: string): string {
    if (cwd !== undefined && !existsSync(cwd)) throw new Error(`The folder ${cwd} is not there.`);
    const base = /^\.work[\\/]runs[\\/]/.test(p) ? this.place.folder : (cwd ?? this.place.checkout);
    const abs = resolve(base, p);
    const rel = relative(base, abs);
    if (rel.startsWith('..') || isAbsolute(rel)) throw new Error(`${p} is outside the run's folders.`);
    return abs;
  }

  /** Run file paths in a text, as an agent or a script in another folder reaches them (assumption W16). */
  atRunFiles(text: string): string {
    return text.split(this.runRel).join(`${this.runDir.replace(/\\/g, '/')}/`);
  }

  /** A file's text, or undefined when it is not there. Any other failure to read it is an error. */
  read(p: string, cwd?: string): string | undefined {
    try {
      return readFileSync(this.where(p, cwd), 'utf8');
    } catch (e) {
      if (absent(e)) return undefined;
      throw e;
    }
  }

  write(p: string, text: string, cwd?: string): void {
    const abs = this.where(p, cwd);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, text);
  }

  /** One git move at a time in this repo. The caller gets each move's error; the queue goes on. */
  private one<T>(f: () => T): Promise<T> {
    const next = this.queue.then(f);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /** The effects this worker does; a turn, a script and a check belong to the other workers. */
  perform(e: Exclude<EffectInput, { kind: 'turn' | 'script' | 'check' }>): Promise<EffectResult> {
    switch (e.kind) {
      case 'commit':
        return this.one(() => {
          commitAll(this.place.checkout, e.message);
          return { kind: 'commit' } as const;
        });
      case 'worktree':
        return this.one(() => this.worktree(e.inst));
      case 'snapshot':
        return this.now(() => ({ kind: 'snapshot', hashes: this.hashes(e.paths, e.cwd) }));
      case 'files':
        return this.now(() => this.files(e.copy, e.write));
      case 'save':
        return this.one(() => ({ kind: 'save', branch: commitAll(e.cwd, e.message) }) as const);
      case 'integrate':
        return this.one(() => this.integrate(e.branches));
      case 'gather':
        return this.now(() => this.gather(e.out, e.tpl, e.copies));
      case 'list':
        return this.now(() => {
          const text = this.read(e.list);
          return { kind: 'list', lines: text === undefined ? null : itemsIn(text, e.match) };
        });
      case 'work':
        return this.one(() => this.work());
    }
  }

  /** A move that needs no git queue, as a promise: its result or its error. */
  private now(f: () => EffectResult): Promise<EffectResult> {
    try {
      return Promise.resolve(f());
    } catch (e) {
      return Promise.reject(e instanceof Error ? e : new Error(String(e)));
    }
  }

  hashes(paths: readonly string[], cwd?: string): Record<string, string | null> {
    return Object.fromEntries(paths.map((p) => [p, hashOf(this.where(p, cwd))]));
  }

  /** A git worktree for an instance, on its own branch from the run checkout's HEAD. */
  worktree(inst: string): EffectResult {
    const base = join(this.place.folder, '.work', 'wt', this.place.runId);
    mkdirSync(base, { recursive: true });
    const slug = inst.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
    // the first free number: bounded by the folders already there
    let n = 1;
    while (existsSync(join(base, `${slug}-${String(n)}`))) n++;
    const dir = join(base, `${slug}-${String(n)}`);
    const branch = `flowbench/${this.place.runId}-${slug}-${String(n)}`;
    gitOk(this.place.checkout, ['worktree', 'add', '-b', branch, dir, 'HEAD'], `Could not make a worktree for ${inst}`);
    return { kind: 'worktree', dir, branch };
  }

  /** The files a nested workflow or copy starts from. A file to copy that is not there is an error (assumption W5). */
  files(copy: ReadonlyArray<{ from: string; to: string }>, write: ReadonlyArray<{ to: string; text: string }>): EffectResult {
    for (const c of copy) {
      const text = this.read(c.from);
      if (text === undefined) throw new Error(`${c.from} is not there to copy to ${c.to}.`);
      this.write(c.to, text);
    }
    for (const w of write) this.write(w.to, w.text);
    return { kind: 'files' };
  }

  /** Merge each branch into the run branch; a conflict is aborted and named, never resolved for anyone. */
  integrate(branches: readonly string[]): EffectResult {
    const co = this.place.checkout;
    if (git(co, ['symbolic-ref', '-q', 'HEAD']).code !== 0) throw new Error(`The run checkout ${co} is not on a branch. Check out the run branch first.`);
    for (const b of branches) {
      if (git(co, ['rev-parse', '--verify', '--quiet', `${b}^{commit}`]).code !== 0) throw new Error(`There is no branch "${b}" to integrate.`);
      const m = git(co, ['merge', '--no-ff', '--no-edit', '-q', '-m', `flowbench ${this.place.runId}: integrate ${b}`, b]);
      if (m.code === 0) continue;
      const files = gitOk(co, ['diff', '--name-only', '--diff-filter=U'], `Could not list the conflicts of ${b}`).split(/\r?\n/).filter(Boolean);
      gitOk(co, ['merge', '--abort'], `Could not undo the merge of ${b}`);
      if (!files.length) throw new Error(`Could not merge ${b}: ${lastLine(m.stderr) || lastLine(m.stdout)}`);
      return { kind: 'integrate', ok: false, branch: b, files };
    }
    return { kind: 'integrate', ok: true };
  }

  /**
   * What each copy wrote (`tpl` with `{n}`), merged into `out` in copy order: a JSON array, or
   * sections under each item. A copy that wrote nothing is named, and nothing is merged (W7).
   */
  gather(out: string, tpl: string, copies: ReadonlyArray<{ n: number; line?: string | undefined }>): EffectResult {
    const rel = (p: string) => (p.startsWith('.work/') ? p : `${this.runRel}${p.replace(/^\.\//, '')}`);
    if (!tpl.includes('{n}')) return { kind: 'gather', ok: false, error: `"${tpl}" has no {n} for the copy number.` };
    const json = out.endsWith('.json');
    const parts: string[] = [];
    const missing: string[] = [];
    for (const c of copies) {
      const path = rel(tpl.split('{n}').join(String(c.n)));
      const text = this.read(path);
      if (text === undefined) {
        missing.push(path);
        continue;
      }
      const item = (c.line ?? '').replace(/^[-*+]\s+/, '').replace(/^\d+[.)]\s+/, '');
      parts.push(json ? text.trim() : `## ${item || `Item ${String(c.n)}`}\n\n${text.replace(/\s+$/, '')}\n`);
    }
    if (missing.length) return { kind: 'gather', ok: false, error: `Nothing to merge from ${missing.slice(0, 3).join(', ')}${missing.length > 3 ? ` and ${String(missing.length - 3)} more` : ''}: the copy did not write it.` };
    this.write(rel(out), json ? `[\n${parts.join(',\n')}\n]\n` : parts.join('\n'));
    return { kind: 'gather', ok: true };
  }

  /** What the repository holds as the run ends: the branch, commits since the run's base, uncommitted files. */
  work(): EffectResult {
    const co = this.place.checkout;
    const dirty = gitOk(co, ['status', '--porcelain', '--untracked-files=all'], `Could not read the state of ${co}`)
      .split(/\r?\n/)
      .filter((l) => l.trim() && !/ \.work\//.test(l)).length;
    const b = gitOk(co, ['rev-parse', '--abbrev-ref', 'HEAD'], `Could not read the branch of ${co}`).trim();
    if (!b || b === 'HEAD') return { kind: 'work', dirty };
    const commits = Number(gitOk(co, ['rev-list', '--count', `${this.place.base}..HEAD`], `Could not count the commits since ${this.place.base}`).trim());
    return { kind: 'work', branch: b, dirty, commits };
  }
}
