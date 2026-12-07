import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from '@flowbench/core';
import type { FileTree } from '@flowbench/schema';
import { KIT } from '../src/index.js';
import { installEngine } from '../src/engine.js';
import { BASH, IS_WINDOWS, bashArgs } from './bash.js';

export { BASH, IS_WINDOWS, fromBash, toBash } from './bash.js';

export const KIT_ROOT = fileURLToPath(new URL('..', import.meta.url));
export const REPO_ROOT = join(KIT_ROOT, '../..');
export const FB = '.flowbench/bin/fb.sh';

const GIT_ENV = {
  GIT_AUTHOR_NAME: 'kit test',
  GIT_AUTHOR_EMAIL: 'kit@test.invalid',
  GIT_COMMITTER_NAME: 'kit test',
  GIT_COMMITTER_EMAIL: 'kit@test.invalid',
  GIT_CONFIG_NOSYSTEM: '1',
  // Git for Windows turns autocrlf on (system or global config); the kit hashes files byte for byte
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'core.autocrlf',
  GIT_CONFIG_VALUE_0: 'false',
};

// A Windows program that starts Git Bash hands it one command line, and the MSYS runtime globs
// the unquoted words in it (braces too: reports/{attempt}.md becomes reports/attempt.md). Node
// quotes only words with spaces or quotes, so on Windows the tests quote every word themselves
// (MSVC rules, which the MSYS runtime follows): a shell calling fb.sh passes its words as they are.
const quoteWin = (a: string): string => `"${a.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
const bashSpawn = (args: string[]) =>
  IS_WINDOWS ? { args: args.map(quoteWin), opts: { windowsVerbatimArguments: true, argv0: quoteWin(BASH) } } : { args, opts: {} };

export interface Run {
  code: number;
  out: string;
  err: string;
  lines: string[];
  last: string;
}

/** Runs `cmd`; "bash" is the portable BASH, with native paths in its arguments in bash's form. */
export function run(cmd: string, args: string[], cwd: string, env: Record<string, string> = {}, input?: string): Run {
  const isBash = cmd === 'bash';
  const b = isBash ? bashSpawn(bashArgs(args)) : { args, opts: {} };
  // These tests run under the gate, which may itself be a step of an engine run; a run's own
  // variables must not leak into the throwaway repos they build.
  const { FLOWBENCH_RUN: _run, FLOWBENCH_ROOT: _root, ...inherited } = process.env;
  const r = spawnSync(isBash ? BASH : cmd, b.args, {
    ...b.opts,
    cwd,
    encoding: 'utf8',
    env: { ...inherited, ...GIT_ENV, ...env },
    timeout: 60_000,
    ...(input !== undefined ? { input } : {}),
  });
  const out = r.stdout ?? '';
  const lines = out.split(/\r?\n/).filter((l) => l !== '');
  return { code: r.status ?? -1, out, err: r.stderr ?? '', lines, last: lines.at(-1) ?? '' };
}

/** The engine in place for `cwd`'s main checkout, as the app (or `flowbench run`) puts it before a call. */
export const withEngine = (cwd: string): string => {
  try {
    return installEngine(cwd);
  } catch {
    return ''; // no such folder yet: the call fails on its own
  }
};

/** `bash .flowbench/bin/fb.sh <args>` in `cwd`, with the engine in place. */
export const fb = (cwd: string, ...args: string[]): Run => (withEngine(cwd), run('bash', [FB, ...args], cwd));

/** `fb.sh <args>` with `input` on stdin (put). */
export const fbIn = (cwd: string, input: string, ...args: string[]): Run => (withEngine(cwd), run('bash', [FB, ...args], cwd, {}, input));

export const git = (cwd: string, ...args: string[]): Run => {
  const r = run('git', ['-c', 'commit.gpgsign=false', ...args], cwd);
  if (r.code !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.err}`);
  // a new repo starts on main (git 2.23, on Windows PCs, has no init.defaultBranch or init -b)
  if (args[0] === 'init') run('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], cwd);
  return r;
};

const temps: string[] = [];
export function tempDir(prefix: string): string {
  // the long name: Windows temp folders can be 8.3 short names (RUNNER~1), which git expands
  const d = realpathSync.native(mkdtempSync(join(tmpdir(), `fb-kit-${prefix}-`)));
  temps.push(d);
  return d;
}
export function cleanTemps(): void {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
}

export function writeFile(root: string, rel: string, content: string, executable = false): void {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content);
  chmodSync(abs, executable ? 0o755 : 0o644);
}

/** A fresh git repo with one commit. */
export function gitRepo(files: Record<string, string> = { 'README.md': '# target\n' }): string {
  const d = tempDir('repo');
  git(d, 'init', '-q');
  for (const [p, c] of Object.entries(files)) writeFile(d, p, c);
  git(d, 'add', '-A');
  git(d, 'commit', '-q', '-m', 'init');
  return d;
}

/** compile(fixtures/pad-like/workflow.json) with the real KIT. */
export function padTree(): FileTree {
  const src = JSON.parse(readFileSync(join(REPO_ROOT, 'fixtures/pad-like/workflow.json'), 'utf8')) as unknown;
  const r = compile(src, { kit: KIT, compilerVersion: '0.1.0' });
  if (!r.ok || !r.tree) throw new Error('pad-like does not compile: ' + JSON.stringify(r.diagnostics));
  return r.tree;
}

/** The compiled harness written to a folder, as an unzipped harness would be. */
export function harnessDir(tree: FileTree = padTree()): string {
  const d = tempDir('harness');
  for (const f of tree.files) writeFile(d, f.path, f.content, f.executable);
  return d;
}
