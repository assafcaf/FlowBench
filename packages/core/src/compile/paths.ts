/** Where generated files and run files live, and how a path template is written for each reader
 *  (the orchestrator, an agent): script files, `{run}`/`{item}`/`{attempt}`/`{copy}` templates and
 *  the per-copy folders of a dispatched workflow. */
import type { ScriptDef } from '@flowbench/schema';

/* ──────────────── scripts ──────────────── */

const EXT = { bash: 'sh', python3: 'py', node: 'mjs' } as const;
const SHEBANG = { bash: '#!/usr/bin/env bash', python3: '#!/usr/bin/env python3', node: '#!/usr/bin/env node' } as const;

export const scriptFile = (s: ScriptDef): string => `.flowbench/scripts/${s.name}.${EXT[s.runtime]}`;
export const shebang = (s: ScriptDef): string => SHEBANG[s.runtime];

/* ──────────────── path rendering ──────────────── */

/** Internal path templates keep `{run}`, `{item}`, `{attempt}`; render for each reader. */
export const forOrchestrator = (p: string): string => p.replace(/\{run\}/g, '$RUN').replace(/\{item\}/g, '<n>').replace(/\{attempt\}/g, '<attempt>').replace(/\{copy\}/g, '<copy>');
export const forAgent = (p: string): string => p.replace(/\{run\}/g, '<run>').replace(/\{item\}/g, '<n>').replace(/\{attempt\}/g, '<attempt>').replace(/\{copy\}/g, '<copy>');

/** The folder of one copy's run files, under the run folder (docs/runs-copies.md). */
export const COPY_DIR = 'copies/{copy}/';

/** A run-folder path in a copy's own folder (`.work/runs/{run}/x.md` → `.work/runs/{run}/copies/{copy}/x.md`); other paths as they are. */
export const inCopyDir = (p: string): string => {
  const rel = relRun(p);
  return rel === undefined || rel.startsWith(COPY_DIR) ? p : p.slice(0, p.length - rel.length) + COPY_DIR + rel;
};

/**
 * Where a copy per item finds its own item: a file holding its one line, in its own folder, named
 * as the block's list is (`.work/runs/{run}/tasks.md` → `.work/runs/{run}/copies/{copy}/tasks.md`).
 * The engine writes it there (the plan's `copies.own`), and the copy's steps read it there, so the
 * item reaches its agents only through a file their brief names (finding F1).
 */
export const ownList = (list: string): string => `.work/runs/{run}/${COPY_DIR}${list.slice(list.lastIndexOf('/') + 1)}`;

/** The merged file of a path in a copy's folder: the same path without the copy's folder. */
export const outOfCopyDir = (p: string): string => p.replace(`/${COPY_DIR}`, '/');

/** A copy's path that `fb.sh gather` merges: one file per copy (not one per item or per try, which stay in each copy's folder). */
export const gathered = (rel: string): boolean => rel.startsWith(COPY_DIR) && !/\{item\}|\{attempt\}/.test(rel);

/** What a dispatched workflow block outputs for a path its copies wrote: the merged file, or
 *  (per item or per try) the files in every copy's folder (`copies/<every copy>/…`). `inCopy`: the block
 *  itself runs in a copy, whose copies are `<copy>-<n>`. */
export function copiesOut(p: string, inCopy: boolean): string {
  const rel = relRun(p);
  if (rel === undefined || !rel.startsWith(COPY_DIR)) return p;
  if (gathered(rel)) return inCopy ? inCopyDir(outOfCopyDir(p)) : outOfCopyDir(p);
  return p.replace(`/${COPY_DIR}`, inCopy ? '/copies/{copy}-*/' : '/copies/*/');
}

/** A path under the run folder, relative to it (`fb.sh put|path|--stdout|--feedback-from`). */
export const relRun = (p: string): string | undefined => {
  const m = /^(?:\.\/)?\.work\/runs\/\{run\}\/(.+)$/.exec(p);
  return m ? m[1] : undefined;
};
