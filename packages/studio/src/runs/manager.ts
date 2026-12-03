/**
 * The studio server's side of runs, now that runs are the engine's (docs/cutover-spec.md): the
 * folders a run may start in (folders.ts), the agent chosen in Settings (its target decides which
 * harness files the launch dresses), the harness's preflight (fb.ts), a hold on a checkout while a
 * launch dresses and commits it, and the launch progress the Run dialog follows.
 */
import { basename } from 'node:path';
import { lockHarness, NEEDS_CLAUDE, paramsFor, preflightArgs, RunError, type RecentStore, type RepoStore, type RunManagerOptions } from './common.js';
import { shellFb } from './fb.js';
import { createFolders } from './folders.js';
import type { FolderInfo, RunEvent } from './types.js';

export type { FolderInfo, RecentStore, RepoStore, RunManagerOptions };
export { lockHarness, NEEDS_CLAUDE, paramsFor, preflightArgs, RunError };

const shared = ((globalThis as { __flowbenchLaunchStreams?: Set<(e: RunEvent) => void> }).__flowbenchLaunchStreams ??= new Set());

export function createRunManager(o: RunManagerOptions) {
  const streams = o.streams ?? shared;
  /** Checkouts a launch is dressing and committing now. */
  const busy = new Set<string>();
  const { known, paths, folders } = createFolders(o);

  /** Hold a folder while a launch dresses and commits it, so no other launch works in its checkout meanwhile. */
  function hold(folder: string): () => void {
    if (busy.has(folder)) throw new RunError(409, `Another run is being prepared in ${basename(folder)}. Wait for it.`);
    busy.add(folder);
    return () => {
      busy.delete(folder);
    };
  }

  return {
    known,
    paths,
    folders,
    hold,
    /** A launch is dressing or committing in the folder's checkout. */
    isBusy: (folder: string) => busy.has(folder),
    /** Send an event to every stream (launch progress). */
    broadcast(e: RunEvent): void {
      for (const fn of streams) fn(e);
    },
    subscribe(fn: (e: RunEvent) => void): () => void {
      streams.add(fn);
      return () => streams.delete(fn);
    },
    recents: o.recents,
    repos: o.repos,
    agent: o.agent,
    fb: o.fb ?? shellFb,
  };
}

export type RunManager = ReturnType<typeof createRunManager>;
