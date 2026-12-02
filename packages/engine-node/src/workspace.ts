/**
 * The workspace worker: files and git for one run, one git move at a time (docs/engine-spec.md §5).
 *
 * A run has two places: the repo's main checkout (`folder`), which holds the run's own files under
 * `.work/runs/<run>/`, and the run checkout (`checkout`) on the run branch, where its work lands.
 * An agent in a worktree works in its own folder; a run file is always read and written in
 * `folder`, wherever the agent works.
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
}

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

export function git(cwd: string, args: string[]): GitResult {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 120_000 });
  return { code: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? r.error?.message ?? '' };
}

const lastLine = (t: string) => t.trim().split(/\r?\n/).at(-1) ?? '';

/** The items of a list file: a JSON array, else the lines that match `match`, else markdown list lines. */
export function itemsIn(text: string, match?: string): string[] {
  const t = text.trim();
  if (!match && t.startsWith('[')) {
    try {
      const a = JSON.parse(t) as unknown;
      if (Array.isArray(a)) return a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x)));
    } catch {
      /* not JSON: lines */
    }
  }
  let rx: RegExp | undefined;
  try {
    rx = match ? new RegExp(match) : undefined;
  } catch {
    rx = undefined;
  }
  return text
    .split(/\r?\n/)
    .filter((l) => (rx ? rx.test(l) : /^\s*(?:[-*+]|\d+[.)])\s+\S/.test(l)))
    .map((l) => l.trim());
}

/** A file's content hash; null when it is not there or empty (an empty file is not written work). */
export function hashOf(abs: string): string | null {
  try {
    const st = statSync(abs);
    if (!st.isFile() || st.size === 0) return null;
    return createHash('sha1').update(readFileSync(abs)).digest('hex');
  } catch {
    return null;
  }
}

/** Commit everything in a folder (the engine never asks an agent to commit) and say its branch. */
export function commitAll(dir: string, message: string): string | null {
  git(dir, ['add', '-A']);
  if (git(dir, ['diff', '--cached', '--quiet']).code !== 0) {
    if (git(dir, ['commit', '-q', '-m', message]).code !== 0) git(dir, ['-c', 'user.name=FlowBench', '-c', 'user.email=flowbench@localhost', 'commit', '-q', '-m', message]);
  }
  const b = git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim();
  return b && b !== 'HEAD' ? b : null;
}

export class Workspace {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(readonly place: RunPlace) {}

  /** The run's own files, as a path prefix in plans and briefs. */
  get runRel(): string {
    return `.work/runs/${this.place.runId}/`;
  }

  get runDir(): string {
    return join(this.place.folder, '.work', 'runs', this.place.runId);
  }

  /** Where a plan path is: a run file in the main checkout, anything else where the work happens. */
  where(p: string, cwd?: string): string {
    if (isAbsolute(p)) return p;
    const base = /^\.work[\\/]runs[\\/]/.test(p) ? this.place.folder : cwd && existsSync(cwd) ? cwd : this.place.checkout;
    const abs = resolve(base, p);
    const rel = relative(base, abs);
    if (rel.startsWith('..') || isAbsolute(rel)) throw new Error(`${p} is outside the run's folders.`);
    return abs;
  }

  /** Run file paths in a text, as an agent or a script in another folder reaches them. */
  atRunFiles(text: string): string {
    return text.split(this.runRel).join(`${this.runDir.replace(/\\/g, '/')}/`);
  }

  read(p: string, cwd?: string): string | undefined {
    try {
      return readFileSync(this.where(p, cwd), 'utf8');
    } catch {
      return undefined;
    }
  }

  write(p: string, text: string, cwd?: string): void {
    const abs = this.where(p, cwd);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, text);
  }

  /** One git move at a time in this repo. */
  private one<T>(f: () => T): Promise<T> {
    const next = this.queue.then(f);
    this.queue = next.catch(() => undefined);
    return next;
  }

  perform(e: EffectInput): Promise<EffectResult> | undefined {
    switch (e.kind) {
      case 'commit':
        return this.one(() => {
          commitAll(this.place.checkout, e.message);
          return { kind: 'commit' } as const;
        });
      case 'worktree':
        return this.one(() => this.worktree(e.inst));
      case 'snapshot':
        return Promise.resolve({ kind: 'snapshot', hashes: this.hashes(e.paths, e.cwd) });
      case 'files':
        return Promise.resolve(this.files(e.copy, e.write));
      case 'save':
        return this.one(() => ({ kind: 'save', branch: commitAll(e.cwd, e.message) }) as const);
      case 'integrate':
        return this.one(() => this.integrate(e.branches));
      case 'gather':
        return Promise.resolve(this.gather(e.out, e.tpl, e.copies));
      case 'list': {
        const text = this.read(e.list);
        return Promise.resolve({ kind: 'list', lines: text === undefined ? null : itemsIn(text, e.match) });
      }
      case 'work':
        return this.one(() => this.work());
      default:
        return undefined;
    }
  }

  hashes(paths: string[], cwd?: string): Record<string, string | null> {
    return Object.fromEntries(paths.map((p) => [p, hashOf(this.where(p, cwd))]));
  }

  /** A git worktree for an instance, on its own branch from the run checkout's HEAD. */
  worktree(inst: string): EffectResult {
    const base = join(this.place.folder, '.work', 'wt', this.place.runId);
    mkdirSync(base, { recursive: true });
    const slug = inst.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
    let seq = 1;
    while (existsSync(join(base, `${slug}-${seq}`))) seq++;
    const dir = join(base, `${slug}-${seq}`);
    const branch = `flowbench/${this.place.runId}-${slug}-${seq}`;
    const r = git(this.place.checkout, ['worktree', 'add', '-b', branch, dir, 'HEAD']);
    if (r.code !== 0) throw new Error(`Could not make a worktree for ${inst}: ${lastLine(r.stderr) || lastLine(r.stdout)}`);
    return { kind: 'worktree', dir, branch };
  }

  files(copy: Array<{ from: string; to: string }>, write: Array<{ to: string; text: string }>): EffectResult {
    for (const c of copy) {
      const text = this.read(c.from);
      if (text !== undefined) this.write(c.to, text);
    }
    for (const w of write) this.write(w.to, w.text);
    return { kind: 'files' };
  }

  /** Merge each branch into the run branch; a conflict is aborted and named, never resolved for anyone. */
  integrate(branches: string[]): EffectResult {
    const co = this.place.checkout;
    if (!git(co, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim() || git(co, ['symbolic-ref', '-q', 'HEAD']).code !== 0) throw new Error(`The run checkout ${co} is not on a branch. Check out the run branch first.`);
    for (const b of branches) {
      if (git(co, ['rev-parse', '--verify', '--quiet', `${b}^{commit}`]).code !== 0) throw new Error(`There is no branch "${b}" to integrate.`);
      const m = git(co, ['merge', '--no-ff', '--no-edit', '-q', '-m', `flowbench ${this.place.runId}: integrate ${b}`, b]);
      if (m.code === 0) continue;
      const files = git(co, ['diff', '--name-only', '--diff-filter=U']).stdout.split(/\r?\n/).filter(Boolean);
      git(co, ['merge', '--abort']);
      if (!files.length) throw new Error(`Could not merge ${b}: ${lastLine(m.stderr) || lastLine(m.stdout)}`);
      return { kind: 'integrate', ok: false, branch: b, files };
    }
    return { kind: 'integrate', ok: true };
  }

  /** What each copy wrote (`tpl` with `{n}`), merged into `out` in copy order: a JSON array, or sections under each item. */
  gather(out: string, tpl: string, copies: Array<{ n: number; line?: string }>): EffectResult {
    const rel = (p: string) => (p.startsWith(this.runRel) || p.startsWith('.work/') ? p : `${this.runRel}${p.replace(/^\.\//, '')}`);
    if (!tpl.includes('{n}')) return { kind: 'gather', ok: false, error: `"${tpl}" has no {n} for the copy number.` };
    const json = out.endsWith('.json');
    const parts: string[] = [];
    for (const c of copies) {
      const text = this.read(rel(tpl.split('{n}').join(String(c.n))));
      if (text === undefined) continue;
      const item = (c.line ?? '').replace(/^[-*+]\s+/, '').replace(/^\d+[.)]\s+/, '');
      parts.push(json ? text.trim() : `## ${item || `Item ${c.n}`}\n\n${text.replace(/\s+$/, '')}\n`);
    }
    this.write(rel(out), json ? `[\n${parts.join(',\n')}\n]\n` : parts.join('\n'));
    return { kind: 'gather', ok: true };
  }

  /** What the repository holds as the run ends: the branch, commits since the run began, uncommitted files. */
  work(): EffectResult {
    const co = this.place.checkout;
    if (!existsSync(co)) return { kind: 'work', dirty: 0 };
    const dirty = git(co, ['status', '--porcelain', '--untracked-files=all']).stdout.split(/\r?\n/).filter((l) => l.trim() && !/ \.work\//.test(l)).length;
    const b = git(co, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim();
    if (!b || b === 'HEAD') return { kind: 'work', dirty };
    // the branch's first reflog entry is where the run began
    const from = git(co, ['reflog', 'show', '--format=%H', b, '--']).stdout.trim().split('\n').filter(Boolean).at(-1);
    const n = from ? Number(git(co, ['rev-list', '--count', `${from}..HEAD`]).stdout.trim()) : NaN;
    return { kind: 'work', branch: b, dirty, ...(Number.isFinite(n) ? { commits: n } : {}) };
  }
}
