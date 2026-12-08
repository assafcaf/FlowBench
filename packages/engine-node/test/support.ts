/**
 * What the worker tests share: a real git repo dressed with one script, a deterministic clock, an
 * error sink that fails the test (no error is ever dropped, R6), and plans built from the
 * contract's own types (the package never depends on the compiler).
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PlanAgent, PlanStep, RunPlanContract } from '@flowbench/contracts';
import { Run, type LogStore, type Workers } from '@flowbench/engine';
import { afterEach, expect } from 'vitest';
import { findPython, type MachineTools, type RunPlace } from '../src/index.js';

/** The machine's bash, as the engine process would pass it (CI on Windows sets Git Bash here). */
export const BASH = process.env['FLOWBENCH_BASH'] ?? 'bash';

/** The programs that run scripts here, found as the engine process finds them. */
export const TOOLS: MachineTools = { platform: process.platform, bash: BASH, python: findPython() };

/** Git in `cwd`, which must succeed: its output. */
export const sh = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' });

/** A fresh empty folder. */
export const tmp = (prefix = 'fb-node-'): string => mkdtempSync(join(tmpdir(), prefix));

/** The content of the one script every test repo is dressed with: passes when notes/ holds at least `$1` files. */
export const CHECK_NOTES = 'set -e\nn="$(ls notes 2>/dev/null | wc -l)"\n[ "$n" -ge "${1:-1}" ] || { echo "only $n notes"; exit 1; }\necho ok\n';

/** Dress `dir` with scripts: each in .flowbench/scripts/, named in the manifest, hashed in the lock. */
export function dress(dir: string, scripts: Readonly<Record<string, { file: string; body: string }>>): void {
  mkdirSync(join(dir, '.flowbench', 'scripts'), { recursive: true });
  const entries = Object.entries(scripts);
  for (const [, s] of entries) writeFileSync(join(dir, s.file), s.body);
  writeFileSync(join(dir, '.flowbench', 'manifest.json'), JSON.stringify({ scripts: entries.map(([name, s]) => ({ name, file: s.file })) }));
  writeFileSync(join(dir, '.flowbench', 'lock.json'), JSON.stringify({ files: entries.map(([, s]) => ({ path: s.file, sha256: createHash('sha256').update(s.body).digest('hex') })) }));
}

/** A repo dressed with `check-notes`, committed, on the run branch `run-1`; its place, with the base it started from. */
export function repo(): RunPlace & { dir: string } {
  const dir = tmp('fb-engine-');
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, 'config', 'user.email', 't@t');
  sh(dir, 'config', 'user.name', 't');
  dress(dir, { 'check-notes': { file: '.flowbench/scripts/check-notes.sh', body: CHECK_NOTES } });
  writeFileSync(join(dir, '.gitignore'), '.work/\n');
  writeFileSync(join(dir, 'shared.md'), 'base\n');
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-qm', 'base');
  const base = sh(dir, 'rev-parse', 'HEAD').trim();
  sh(dir, 'checkout', '-qb', 'run-1');
  return { dir, runId: 'r1', files: join(dir, '.work', 'runs', 'r1'), checkout: dir, worktrees: join(dir, '.work', 'wt', 'r1'), base, branch: 'run-1' };
}

/** What a run in `p` is pinned to (RunStarted, finding F3): the repo, the commit it began from, its branch. */
export const pinOf = (p: RunPlace): { project: string; harness: string; place: { repo: string; base: string; branch: string } } => ({
  project: 'p1',
  harness: `sha256:${'0'.repeat(64)}`,
  place: { repo: p.checkout, base: p.base, branch: 'run-1' },
});

/** A clock that moves one second each time it is read: deterministic, ISO 8601. */
export function clock(): () => string {
  let t = Date.UTC(2026, 0, 1);
  return () => new Date((t += 1000)).toISOString();
}

/** Errors the engine reported outside a command; each test ends with none. */
export const reported: unknown[] = [];
afterEach(() => {
  const got = reported.splice(0);
  expect(got).toEqual([]);
});

export function runWith(id: string, o: { log: LogStore; workers: Workers }): Run {
  return new Run(id, { ...o, now: clock(), onError: (_run, e) => reported.push(e) });
}

/** What a test expects to be there: the value, or a failure naming what was missing (no `!`, R3). */
export function present<T>(value: T | null | undefined, what: string): T {
  if (value === undefined || value === null) throw new Error(`expected ${what}, found none`);
  return value;
}

export const agent = (id: string, extra: Partial<PlanAgent> = {}): PlanAgent => ({
  id,
  key: `main.${id}`,
  name: id,
  kind: 'agent',
  agent: `a-${id}`,
  me: id,
  canAsk: false,
  worktree: false,
  commit: false,
  brief: { text: `Do ${id}.`, outputs: [], checks: [], params: [] },
  talksTo: [],
  ...extra,
});

/** A check step on `check-notes` that halts when it fails. */
export const checkStep = (id: string, args: string[]): PlanStep => ({ id, key: `main.${id}`, name: 'Notes there?', kind: 'check', script: 'check-notes', args, tries: [], pass: { go: { skip: [] } }, fail: { halt: true } });

/** A one-workflow plan: start, the stages given, end. */
export function plan(steps: readonly PlanStep[], stages: string[][]): RunPlanContract {
  const all: Record<string, PlanStep> = { start: { id: 'start', key: 'main.start', name: 'Start', kind: 'trigger' }, end: { id: 'end', key: 'main.end', name: 'End', kind: 'end', result: 'success' } };
  for (const s of steps) all[s.id] = s;
  return { format: 'flowbench.runplan/v1', workflows: { main: { id: 'main', name: 'Main', stages: [['start'], ...stages, ['end']], steps: all, isRoot: true } }, entries: [] };
}
