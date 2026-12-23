/**
 * Names the old publish overwrote (tech lead, 2026-12-06). Before registry/1.2 the web app renamed
 * a project after its harness name on every publish: a `ProjectRenamed` written right after the
 * project's `VersionPublished`, carrying that version's harness name. The name the person gave
 * the project is still in the event stream, in the event that set the name before. This finds
 * those projects from the events alone; the Registry restores them once (`Registry.restoreNames`).
 *
 * A rename is a publish-rename only when all of these hold, so a rename a person made is never one:
 * - the project's event just before it is a `VersionPublished` (one write after the other), and
 * - its name is that version's harness name, trimmed, as the old app sent it.
 * Only a project whose newest name came from such a rename is reported: a later rename by anyone
 * is theirs, and stays.
 */
import type { RegistryEvent } from '@flowbench/contracts';
import { nameKey } from './store.js';

/** A project whose name the old publish set, and the name before it. */
export interface PublishRename {
  project: string;
  /** Its name now: the harness name the publish gave it. */
  current: string;
  /** The name it had before the first of the publish-renames in a row. */
  earlier: string;
  /** The id of the publish-rename event this undoes (the newest one). */
  event: string;
}

/** The versions whose harness names `publishRenames` needs: each `VersionPublished` that a rename follows. */
export function publishesFollowedByRename(events: readonly RegistryEvent[]): Array<{ project: string; version: number }> {
  const out: Array<{ project: string; version: number }> = [];
  for (const list of byProject(events).values()) {
    for (const [i, e] of list.entries()) {
      const before = list[i - 1];
      if (e.type === 'ProjectRenamed' && before?.type === 'VersionPublished') out.push({ project: before.body.project, version: before.body.version });
    }
  }
  return out;
}

/**
 * The projects to restore. `harnessOf(project, version)` gives a published version's harness name,
 * or undefined when it is not known (then that rename is not taken for a publish-rename).
 */
export function publishRenames(events: readonly RegistryEvent[], harnessOf: (project: string, version: number) => string | undefined): PublishRename[] {
  const out: PublishRename[] = [];
  for (const [project, list] of byProject(events)) {
    if (list.some((e) => e.type === 'ProjectDeleted')) continue;
    // Every event that set the name, in order, and whether the old publish wrote it.
    const names: Array<{ name: string; byPublish: boolean; id: string }> = [];
    for (const [i, e] of list.entries()) {
      if (e.type === 'ProjectCreated' || e.type === 'ProjectImported') names.push({ name: e.body.name, byPublish: false, id: e.id });
      if (e.type !== 'ProjectRenamed') continue;
      const before = list[i - 1];
      const harness = before?.type === 'VersionPublished' ? harnessOf(project, before.body.version) : undefined;
      names.push({ name: e.body.name, byPublish: harness !== undefined && harness.trim() === e.body.name, id: e.id });
    }
    const newest = names.at(-1);
    if (newest === undefined || !newest.byPublish) continue;
    // Back over publish-renames in a row, to the name a person (or create, or import) set.
    const earlier = names.findLast((n) => !n.byPublish);
    if (earlier === undefined || nameKey(earlier.name) === nameKey(newest.name)) continue;
    out.push({ project, current: newest.name, earlier: earlier.name, event: newest.id });
  }
  return out;
}

/** Each project's events, in stream order. */
function byProject(events: readonly RegistryEvent[]): Map<string, RegistryEvent[]> {
  const m = new Map<string, RegistryEvent[]>();
  for (const e of events) {
    // a result is not a change to the design: it never stands between a publish and its rename
    if (e.type === 'ResultRecorded' || e.type === 'ResultWithdrawn') continue;
    const list = m.get(e.body.project);
    if (list) list.push(e);
    else m.set(e.body.project, [e]);
  }
  return m;
}
