/**
 * Real git repositories in temporary folders, for the workspace, script and agent workers and the
 * end-to-end tests. Every repository is made from nothing here, so no test depends on a machine's
 * own repositories, settings or global git config.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/** git with no user or system config, a fixed author, and no prompts. */
export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      PATH: process.env['PATH'] ?? '',
      HOME: cwd,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
    },
  }).trim();
}

export interface Repo {
  root: string;
  write(path: string, text: string, mode?: number): void;
  read(path: string): string;
  has(path: string): boolean;
  commit(message: string): string;
  git(...args: string[]): string;
  /** Uncommitted changes, as `git status --porcelain` lines. */
  dirty(): string[];
  dispose(): void;
}

/** A repository with one commit on `main`, holding `files`. */
export function makeRepo(files: Record<string, string | { text: string; mode: number }> = { 'README.md': '# test\n' }): Repo {
  const root = mkdtempSync(join(tmpdir(), 'fb-repo-'));
  const r: Repo = {
    root,
    write(path, text, mode) {
      const p = join(root, path);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, text);
      if (mode !== undefined) chmodSync(p, mode);
    },
    read: (path) => readFileSync(join(root, path), 'utf8'),
    has: (path) => existsSync(join(root, path)),
    commit(message) {
      git(root, 'add', '-A');
      git(root, 'commit', '-q', '--allow-empty', '-m', message);
      return git(root, 'rev-parse', 'HEAD');
    },
    git: (...args) => git(root, ...args),
    dirty: () => git(root, 'status', '--porcelain').split('\n').filter(Boolean),
    dispose: () => { rmSync(root, { recursive: true, force: true }); },
  };
  git(root, 'init', '-q', '-b', 'main');
  // the repository's own identity, as a real one has: the engine commits as the repository says (W3)
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'user.email', 'test@example.invalid');
  for (const [p, f] of Object.entries(files)) {
    if (typeof f === 'string') r.write(p, f);
    else r.write(p, f.text, f.mode);
  }
  r.commit('start');
  return r;
}

/**
 * Whether processes are still alive, known without waiting on time (R8). A named pipe is made at
 * `path`; a process proves it is alive by holding its write end open (`exec 3>"$path"` in a script,
 * which children inherit). The kernel closes a process's files when it exits, so the reader sees the
 * end of the pipe exactly when the last holder is gone: a signal, not a guess.
 *   - `opened` resolves when the first holder opened the pipe (the work has started);
 *   - `gone` resolves when every holder has exited. If one outlives what should have killed it,
 *     `gone` never resolves and the test fails by its own timeout, naming the line it waited on.
 * Opening a pipe's read end blocks until a writer comes, so the read side is opened at once, here.
 */
export function holders(path: string): { opened: Promise<void>; gone: Promise<void> } {
  execFileSync('mkfifo', [path]);
  const s = createReadStream(path);
  const opened = new Promise<void>((resolve, reject) => {
    s.once('open', () => {
      resolve();
    });
    s.once('error', reject);
  });
  const gone = new Promise<void>((resolve, reject) => {
    s.on('data', () => undefined); // a holder may write; only the end matters
    s.once('end', () => {
      resolve();
    });
    s.once('error', reject);
  });
  return { opened, gone };
}

/**
 * Dress a repository as publishing a workflow does (fb-sh-contract.md 2-2; assumptions W2, W10):
 * `.work/` is ignored, each script is a file under `.flowbench/scripts/`, named in
 * `.flowbench/manifest.json` and locked by its SHA-256 in `.flowbench/lock.json`. Then commit.
 */
export function dress(r: Repo, scripts: Readonly<Record<string, string>> = {}): void {
  r.write('.gitignore', '.work/\n');
  const files = Object.entries(scripts).map(([name, body]) => ({ name, file: `.flowbench/scripts/${name}`, text: `#!/usr/bin/env bash\n${body}\n` }));
  for (const f of files) r.write(f.file, f.text, 0o755);
  r.write('.flowbench/manifest.json', JSON.stringify({ scripts: files.map((f) => ({ name: f.name, file: f.file })) }));
  r.write('.flowbench/lock.json', JSON.stringify({ files: files.map((f) => ({ path: f.file, sha256: createHash('sha256').update(f.text).digest('hex') })) }));
  r.commit('dress');
}
