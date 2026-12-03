/**
 * Finding the old runs on this machine (CONV1): the studio records under `<app>/.flowbench/runs/`,
 * and run folders under `<repo>/.work/runs/` that no record names (a run started from a terminal,
 * or a record that was deleted). It only reads; nothing it finds is moved or changed.
 */
import { createHash } from 'node:crypto';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { OLD_RUN_ID, RID, readRecord, type OldFolder, type OldRun } from './old.js';

/** A text read from the old files: at most 32 MiB (IM6). */
export const MAX_TEXT = 32 * 1024 * 1024;
/** The run files listed per run (IM6). */
export const MAX_FILES = 1000;
/** What the old run folder kept for itself, left out of its files (as the old run page did). */
const INTERNALS = new Set(['steps', 'loops', 'gates', 'waits', 'seq', 'checks', 'run.env']);

/** The studio's rid for a run folder: six hex digits of the folder's sha256, then the run id. */
export const ridOf = (folder: string, runId: string): string => `${createHash('sha256').update(folder).digest('hex').slice(0, 6)}-${runId}`;

async function text(path: string): Promise<string | undefined> {
  try {
    const s = await stat(path);
    if (!s.isFile()) return undefined;
    if (s.size > MAX_TEXT) throw new Error(`${path} is larger than ${String(MAX_TEXT)} bytes`);
    return await readFile(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
}

async function names(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).sort();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT' || (e as NodeJS.ErrnoException).code === 'ENOTDIR') return [];
    throw e;
  }
}

/** Every `<dir>/<name><ext>` text, by name. */
async function texts(dir: string, ext: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const n of await names(dir)) {
    if (!n.endsWith(ext)) continue;
    const t = await text(join(dir, n));
    if (t !== undefined) out[n.slice(0, -ext.length)] = t;
  }
  return out;
}

async function files(dir: string, under: string, out: string[]): Promise<void> {
  for (const n of await names(join(dir, under))) {
    if (out.length >= MAX_FILES) return;
    if (under === '' && INTERNALS.has(n)) continue;
    const rel = under === '' ? n : `${under}/${n}`;
    const s = await stat(join(dir, rel));
    if (s.isDirectory()) await files(dir, rel, out);
    else if (s.isFile()) out.push(rel);
  }
}

/** One run folder's texts; undefined when the folder is not there. */
export async function readFolder(dir: string): Promise<OldFolder | undefined> {
  try {
    if (!(await stat(dir)).isDirectory()) return undefined;
  } catch {
    return undefined;
  }
  const decision = await texts(join(dir, 'gates'), '.decision');
  const comment = await texts(join(dir, 'gates'), '.comment');
  const gates: OldFolder['gates'] = {};
  for (const [k, d] of Object.entries(decision)) {
    const c = comment[k];
    gates[k] = { decision: d.trim(), ...(c !== undefined ? { comment: c.trim() } : {}) };
  }
  const count = await texts(join(dir, 'loops'), '.count');
  const target = await texts(join(dir, 'loops'), '.target');
  const loops: OldFolder['loops'] = {};
  for (const k of new Set([...Object.keys(count), ...Object.keys(target)])) {
    const c = count[k];
    const t = target[k];
    loops[k] = { ...(c !== undefined ? { count: c.trim() } : {}), ...(t !== undefined ? { target: t.trim() } : {}) };
  }
  const list: string[] = [];
  await files(dir, '', list);
  const log = await text(join(dir, 'log.md'));
  const abandoned = await text(join(dir, 'abandoned'));
  const definition = await text(join(dir, 'definition.json'));
  return {
    steps: await texts(join(dir, 'steps'), '.status'),
    gates,
    loops,
    waits: await texts(join(dir, 'waits'), '.wait'),
    files: list,
    ...(log !== undefined ? { log } : {}),
    ...(abandoned !== undefined ? { abandoned } : {}),
    ...(definition !== undefined ? { definition } : {}),
  };
}

async function real(p: string): Promise<string | undefined> {
  try {
    return await realpath(p);
  } catch {
    return undefined;
  }
}

/** The name `repos` gives a folder (by real path), if any. */
async function repoOf(folder: string, repos: Readonly<Record<string, string>>): Promise<string | undefined> {
  const r = await real(folder);
  if (r === undefined) return undefined;
  for (const [name, path] of Object.entries(repos)) if ((await real(path)) === r) return name;
  return undefined;
}

export interface Found {
  runs: OldRun[];
  /** What could not be read, one line each. */
  problems: string[];
}

/**
 * The old runs of an app folder and of the repositories `repos` names: every studio record
 * (with its run folder when it is still there), then every run folder no record names.
 */
export async function findOldRuns(appRoot: string, repos: Readonly<Record<string, string>> = {}): Promise<Found> {
  const runs: OldRun[] = [];
  const problems: string[] = [];
  const seen = new Set<string>();
  const folders = new Set<string>(Object.values(repos));
  const recDir = join(appRoot, '.flowbench', 'runs');
  const all = await names(recDir);
  for (const n of all) {
    if (!n.endsWith('.json')) continue;
    const rid = n.slice(0, -'.json'.length);
    if (!RID.test(rid)) continue;
    try {
      const record = await text(join(recDir, n));
      if (record === undefined) continue;
      const r = readRecord(record);
      if (typeof r === 'string') {
        problems.push(`${n}: ${r}.`);
        continue;
      }
      const transcript = await text(join(recDir, `${rid}.ndjson`));
      const talks = all.filter((x) => x.startsWith(`${rid}.talk-`) && x.endsWith('.ndjson')).length;
      const dir = OLD_RUN_ID.test(r.runId) ? await readFolder(join(r.folder, '.work', 'runs', r.runId)) : undefined;
      const repo = await repoOf(r.folder, repos);
      runs.push({ kind: 'studio', rid, runId: r.runId, folder: r.folder, record, talks, ...(transcript !== undefined ? { transcript } : {}), ...(dir ? { dir } : {}), ...(repo !== undefined ? { repo } : {}) });
      seen.add(rid);
      seen.add(`${(await real(r.folder)) ?? r.folder}\0${r.runId}`);
      folders.add(r.folder);
    } catch (e) {
      problems.push(`${n}: ${e instanceof Error ? e.message : String(e)}.`);
    }
  }
  const scanned = new Set<string>();
  for (const folder of [...folders].sort()) {
    const where = (await real(folder)) ?? folder;
    if (scanned.has(where)) continue;
    scanned.add(where);
    const base = join(folder, '.work', 'runs');
    for (const runId of await names(base)) {
      if (!OLD_RUN_ID.test(runId)) continue;
      const rid = ridOf(where, runId);
      if (seen.has(rid) || seen.has(`${where}\0${runId}`)) continue;
      try {
        const dir = await readFolder(join(base, runId));
        if (dir?.log === undefined) continue;
        const repo = await repoOf(folder, repos);
        runs.push({ kind: 'folder', rid, runId, folder, talks: 0, dir, ...(repo !== undefined ? { repo } : {}) });
        seen.add(rid);
      } catch (e) {
        problems.push(`${join(base, runId)}: ${e instanceof Error ? e.message : String(e)}.`);
      }
    }
  }
  return { runs, problems };
}
