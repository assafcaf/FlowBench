/**
 * A run's own files, read for people (ES25, engine-api/1.1): a folder's entries, a page at a time,
 * or a file's text, whole. Only inside the run's files folder (ADR-0022): a path that leads out of
 * it, through `..` or a link, is refused, and nothing here ever writes.
 *
 * A file is served whole or not at all (P17): one larger than `fileBytes`, or one that is not UTF-8
 * text, is refused with its size, so a person never reads half a file as if it were all of it.
 */
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { ENGINE_API_LIMITS, fail, ok, type Result, type RunFileEntry, type RunFilesAnswer } from '@flowbench/contracts';

/** A file system answer by its code: `ENOENT`, `ENOTDIR`… */
const codeOf = (e: unknown): string | undefined => (e instanceof Error && 'code' in e && typeof e.code === 'string' ? e.code : undefined);

/** Where `rel` is under `root`, following links, when it is there and stays inside; why not, otherwise. */
async function inside(root: string, rel: string): Promise<Result<string>> {
  let real: string;
  try {
    real = await realpath(join(root, ...rel.split('/').filter((x) => x !== '')));
  } catch (e) {
    if (codeOf(e) === 'ENOENT' || codeOf(e) === 'ENOTDIR') return fail('not_found', `The run has no file ${rel}.`);
    throw e;
  }
  const back = relative(root, real);
  if (back === '..' || back.startsWith(`..${sep}`) || isAbsolute(back)) return fail('invalid', `${rel} leads out of the run's files.`);
  return ok(real);
}

/**
 * The file or folder at `rel` in the run's files folder `dir`. A run whose folder is not made yet
 * has no files: its root answers as an empty folder.
 */
export async function runFiles(dir: string, rel: string, after: string | undefined): Promise<Result<RunFilesAnswer>> {
  let root: string;
  try {
    root = await realpath(dir);
  } catch (e) {
    if (codeOf(e) !== 'ENOENT') throw e;
    return rel === '' ? ok({ kind: 'folder', path: '', entries: [] }) : fail('not_found', `The run has no file ${rel}.`);
  }
  const at = await inside(root, rel);
  if (!at.ok) return at;
  const st = await lstat(at.value);
  if (st.isDirectory()) return folder(root, at.value, rel, after);
  if (!st.isFile()) return fail('refused', `${rel} is not a file or a folder.`);
  if (st.size > ENGINE_API_LIMITS.fileBytes) return fail('refused', `${rel} is ${String(st.size)} bytes; a file is shown only when it is at most ${String(ENGINE_API_LIMITS.fileBytes)} bytes.`, { size: st.size });
  const bytes = await readFile(at.value);
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return fail('refused', `${rel} is not text (it is not UTF-8), so it is not shown.`, { size: st.size });
  }
  return ok({ kind: 'file', path: rel, size: st.size, mtime: st.mtime.toISOString(), text });
}

async function folder(root: string, abs: string, rel: string, after: string | undefined): Promise<Result<RunFilesAnswer>> {
  const names = (await readdir(abs)).sort();
  const entries: RunFileEntry[] = [];
  let next: string | undefined;
  for (const name of names) {
    const path = rel === '' ? name : `${rel}/${name}`;
    if (after !== undefined && path <= after) continue;
    // a link is shown only when it stays inside, as what it leads to
    const at = await inside(root, path);
    if (!at.ok) continue;
    const st = await lstat(at.value);
    if (!st.isFile() && !st.isDirectory()) continue;
    if (entries.length === ENGINE_API_LIMITS.page) {
      next = entries.at(-1)?.path;
      break;
    }
    entries.push({ path, kind: st.isDirectory() ? 'folder' : 'file', size: st.isDirectory() ? 0 : st.size, mtime: st.mtime.toISOString() });
  }
  return ok(next === undefined ? { kind: 'folder', path: rel, entries } : { kind: 'folder', path: rel, entries, next });
}
