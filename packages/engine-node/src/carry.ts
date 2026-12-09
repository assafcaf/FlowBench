/**
 * ADR-0059 amendment 1: the run files a continued run carries, checked in the old run's folder and
 * laid into the new run's, each proven against what the old run's log recorded of it
 * (`carriedFiles` in @flowbench/engine). Nothing is guessed: a file that is gone or differs is named,
 * and the start that would carry it does not happen.
 */
import { copyFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import type { CarriedFile } from '@flowbench/engine';
import { hashOf } from './workspace.js';

/** Where `rel` is inside `dir`; an error for a path that leaves it (a log is data, never trusted with a path out). */
function inside(dir: string, rel: string): string {
  const abs = resolve(dir, rel);
  const r = relative(dir, abs);
  if (r === '' || r.startsWith('..') || isAbsolute(r)) throw new Error(`${rel} is not a path inside the run's folder.`);
  return abs;
}

/** Each carried file that is not in `from` as its run recorded it, in words; [] when all are. */
export function carriedProblems(from: string, run: string, files: readonly CarriedFile[]): string[] {
  const out: string[] = [];
  for (const f of files) {
    const got = hashOf(inside(from, f.rel));
    const want = f.hash ?? (f.text !== undefined ? createHash('sha256').update(f.text).digest('hex') : undefined);
    if (got === null) out.push(`${f.rel}, which ${f.by} wrote in run ${run}, is not in that run's folder any more, so ${f.by} cannot carry over. Untick its carry to run it again, or restart the run from scratch.`);
    else if (want !== undefined && got !== want) out.push(`${f.rel}, which ${f.by} wrote in run ${run}, has changed since it wrote it, so ${f.by} cannot carry over. Untick its carry to run it again, or restart the run from scratch.`);
  }
  return out;
}

/** Copy the carried files from `from` into `to`, after proving every one; throws naming each that is not as recorded, copying nothing. */
export function layCarried(from: string, to: string, run: string, files: readonly CarriedFile[]): void {
  const problems = carriedProblems(from, run, files);
  if (problems.length > 0) throw new Error(problems.join(' '));
  for (const f of files) {
    const dest = inside(to, f.rel);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(inside(from, f.rel), dest);
  }
  // what landed is what was recorded: a file that changed between the proof and the copy is named too
  const landed = carriedProblems(to, run, files.filter((f) => f.hash !== undefined || f.text !== undefined));
  if (landed.length > 0) throw new Error(landed.join(' '));
}
