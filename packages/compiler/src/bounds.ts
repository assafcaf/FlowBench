/**
 * The bounds a request is held to before the compiler reads it (R5, K1 and K4). A document is
 * measured as the JSON text it is sent as; a snapshot by its files and their text.
 */
import { COMPILER_LIMITS, type RepoSnapshot } from '@flowbench/contracts';

const utf8 = new TextEncoder();

/** The size of `value` as JSON text in UTF-8, in bytes. */
export function jsonBytes(value: unknown): number {
  return utf8.encode(JSON.stringify(value)).length;
}

/**
 * How deep `value` nests, counting each object or array as one level, or `undefined` once it passes
 * `limit` (the walk stops there, so a document of any depth is measured in bounded work).
 */
export function depthWithin(value: unknown, limit: number): number | undefined {
  let deepest = 0;
  const stack: Array<{ v: unknown; d: number }> = [{ v: value, d: 0 }];
  for (let item = stack.pop(); item !== undefined; item = stack.pop()) {
    const { v, d } = item;
    if (typeof v !== 'object' || v === null) continue;
    const here = d + 1;
    if (here > limit) return undefined;
    if (here > deepest) deepest = here;
    for (const child of Array.isArray(v) ? v : Object.values(v)) stack.push({ v: child, d: here });
  }
  return deepest;
}

/** Why a document is past its bounds, or `undefined` when it is within them (K1). */
export function docBeyondBounds(doc: unknown): string | undefined {
  const bytes = jsonBytes(doc);
  if (bytes > COMPILER_LIMITS.docBytes) return `The document is ${String(bytes)} bytes as JSON; the most is ${String(COMPILER_LIMITS.docBytes)}.`;
  if (depthWithin(doc, COMPILER_LIMITS.docDepth) === undefined) return `The document nests deeper than ${String(COMPILER_LIMITS.docDepth)} levels.`;
  return undefined;
}

/** Why a snapshot is past its bounds, or `undefined` (K4). */
export function snapshotBeyondBounds(repo: RepoSnapshot): string | undefined {
  const files = Object.keys(repo.files).length + repo.base.length + repo.locks.length + repo.git.dirtyPaths.length;
  if (files > COMPILER_LIMITS.snapshotFiles) return `The snapshot holds ${String(files)} files and paths; the most is ${String(COMPILER_LIMITS.snapshotFiles)}.`;
  let bytes = 0;
  for (const t of [...Object.values(repo.files), ...repo.base.map((b) => b.text), ...repo.locks.map((l) => l.text)]) bytes += utf8.encode(t).length;
  if (bytes > COMPILER_LIMITS.snapshotBytes) return `The snapshot holds ${String(bytes)} bytes of text; the most is ${String(COMPILER_LIMITS.snapshotBytes)}.`;
  return undefined;
}

/** Why a version's build is past its bounds, or `undefined`: a snapshot's bounds (K4), as it is laid down like one. */
export function buildBeyondBounds(build: { files: ReadonlyArray<{ content: string }> }): string | undefined {
  if (build.files.length > COMPILER_LIMITS.snapshotFiles) return `The build holds ${String(build.files.length)} files; the most is ${String(COMPILER_LIMITS.snapshotFiles)}.`;
  let bytes = 0;
  for (const f of build.files) bytes += utf8.encode(f.content).length;
  if (bytes > COMPILER_LIMITS.snapshotBytes) return `The build holds ${String(bytes)} bytes of text; the most is ${String(COMPILER_LIMITS.snapshotBytes)}.`;
  return undefined;
}
