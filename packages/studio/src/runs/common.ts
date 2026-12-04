/**
 * What every part of the runs server shares: its error, the manager's options and the small
 * readers of a dressed folder (manifest, lock, settings).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Manifest } from '@flowbench/schema';
import type { Fb } from './fb.js';
import type { RunEvent } from './types.js';

export const NEEDS_CLAUDE = 'Running workflows needs Claude Code, Codex or Pi. Choose one on Settings · Agent.';
/** No engine service is configured for this server (docs/cutover-spec.md §1). */
export const NO_ENGINE = 'Runs start on the engine service, which this server is not connected to. Set FLOWBENCH_GATEWAY_URL and FLOWBENCH_WEB_TOKEN_FILE, then start the app again.';

export class RunError extends Error {
  constructor(
    public status: number,
    message: string,
    public output?: string,
  ) {
    super(message);
  }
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
  /** The folders a run may start in (FLOWBENCH_READ_DIRS). */
  readDirs: string[];
  fb?: Fb;
  /** Launch progress listeners; default one set shared across module reloads. */
  streams?: Set<(e: RunEvent) => void>;
  /** Recent repos per project; absent = none kept. */
  recents?: RecentStore;
  /** Repos added in the app; absent = only readDirs. */
  repos?: RepoStore;
  /** ADR-0044: the repositories folder (`FLOWBENCH_REPOS_ROOT`): its folders are listed on each ask, and the app adds repositories there. */
  root?: string;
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
