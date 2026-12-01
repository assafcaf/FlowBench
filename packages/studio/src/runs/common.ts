/**
 * What every part of the runs server shares: its error, run ids, the manager's options and the
 * small readers of a dressed folder (manifest, lock, settings).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Manifest } from '@flowbench/schema';
import type { AcpTurn } from '../acp.js';
import type { AgentSpec } from '../agents.js';
import type { Fb, LogInfo } from './fb.js';
import type { RunEvent } from './types.js';

export const INTERRUPTED = 'Interrupted when the server stopped';
export const NEEDS_CLAUDE = 'Running workflows needs Claude Code, Codex or Pi. Choose one on Settings · Agent.';
/** A repo dressed before its workflow definition was dressed with it: the app cannot walk it. */
export const NEEDS_DRESS = (name: string): string => `${name} was dressed by an older FlowBench and has no .flowbench/workflow.json, so this app cannot run it. Dress it again (start the run from the editor's Run dialog, or flowbench dress), then start the run.`;
/** An unfinished run of the old orchestrator with no workflow definition of its own. */
export const OLD_RUN = 'This run was started by the old orchestrator from a repo dressed before the app ran workflows itself, so it cannot go on. Restart it once the repo is dressed again, or abandon it.';

export class RunError extends Error {
  constructor(
    public status: number,
    message: string,
    public output?: string,
  ) {
    super(message);
  }
}

export const hash6 = (folder: string): string => createHash('sha256').update(folder).digest('hex').slice(0, 6);
export const ridOf = (folder: string, runId: string): string => `${hash6(folder)}-${runId}`;

/** What a launch stores on the record (design-2 §1.3 step 6). */
export interface LaunchMeta {
  project?: string;
  version?: number;
  harnessHash?: string;
  /** The caller ran preflight already: it is not run twice. */
  preflighted?: true;
  /** The caller holds the folder (`hold`); start takes the hold over. */
  held?: true;
  /** Restart: the run this one starts over from scratch. */
  restartOf?: string;
  /** Continue on a new version (docs/runs-update.md): the run this one continues, and what it
   *  does after `run-start` and before the inputs are written and the first drive starts (merge the
   *  old run's branch, carry its state). A throw there removes the new run again. */
  continues?: { rid: string; prepare: (runId: string, runDir: string) => Promise<void> };
  /** The workflow definition the run starts with: the engine walks it (protocol.ts). */
  definition?: unknown;
}

/** Repos added in the Run dialog (config.json `runs.repos`), on top of FLOWBENCH_READ_DIRS. */
export interface RepoStore {
  repos(): string[];
  addRepo(path: string): void;
  removeRepo(path: string): void;
}

/** Recent repos per project (config.json `runs.recent`). */
export interface RecentStore {
  recent(project: string): string[];
  addRecent(project: string, path: string): void;
}

export interface RunManagerOptions {
  /** Where records live: `<root>/.flowbench/runs/`. */
  root: string;
  /** The folders a run may start in (FLOWBENCH_READ_DIRS). */
  readDirs: string[];
  /** The chosen agent and model (Settings · Agent). */
  agent: () => { agent: AgentSpec; model?: string };
  fb?: Fb;
  /** For tests: an in-process ACP agent. */
  connect?: AcpTurn['connect'];
  /** Refresh while a turn runs, in ms (default 3000). */
  refreshMs?: number;
  /** SSE listeners; default one set shared across module reloads. */
  streams?: Set<(e: RunEvent) => void>;
  /** Recent repos per project; absent = none kept. */
  recents?: RecentStore;
  /** Repos added in the app; absent = only readDirs. */
  repos?: RepoStore;
}

/** `fb.sh preflight` for one workflow: `--workflow <id>` when the manifest says which workflows use
 *  each setting (a harness dressed before that has an fb.sh that does not take the flag). */
export function preflightArgs(m: { params?: Array<{ workflows?: string[] }> } | undefined, workflow: string): string[] {
  return m?.params?.some((p) => Array.isArray(p.workflows)) ? ['preflight', '--workflow', workflow] : ['preflight'];
}

/** The settings (target params) a workflow uses: those whose `workflows` name it, and any
 *  without that list (an older manifest, or a setting no workflow was seen to use). */
export function paramsFor<T extends { workflows?: string[] }>(params: T[], workflow: string): T[] {
  return params.filter((p) => !p.workflows?.length || p.workflows.includes(workflow));
}

/** The lock's harness, read from `.flowbench/lock.json`. */
export function lockHarness(folder: string): { name: string; version: string; hash?: string } | undefined {
  try {
    const l = JSON.parse(readFileSync(join(folder, '.flowbench', 'lock.json'), 'utf8')) as { harness?: { name?: unknown; version?: unknown; hash?: unknown } };
    if (typeof l?.harness?.name !== 'string') return undefined;
    return { name: l.harness.name, version: String(l.harness.version ?? ''), ...(typeof l.harness.hash === 'string' ? { hash: l.harness.hash } : {}) };
  } catch {
    return undefined;
  }
}

export function readManifest(folder: string): Manifest | undefined {
  try {
    const m = JSON.parse(readFileSync(join(folder, '.flowbench', 'manifest.json'), 'utf8')) as Manifest;
    return Array.isArray(m?.workflows) && Array.isArray(m.entries) ? m : undefined;
  } catch {
    return undefined;
  }
}

export const EMPTY: Manifest = { workflows: [], entries: [] } as unknown as Manifest;

export const FINISHED = new Set(['done', 'failed', 'abandoned']);

export const lastLine = (t: string): string => t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).at(-1) ?? '';
export const fbMessage = (t: string): string => lastLine(t).replace(/^fb\.sh:\s*/, '');

/** The last branch the log records for a key (`STEP <key> done: branch=<b>`, or a REPORT line's `branch=`). */
export function branchInLog(log: LogInfo, key: string): string | undefined {
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^STEP ${esc} done: branch=(\\S+)`);
  for (let i = log.events.length - 1; i >= 0; i--) {
    const m = log.events[i]!.text.match(re);
    if (m) return m[1];
  }
  return undefined;
}
