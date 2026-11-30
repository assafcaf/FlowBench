/**
 * Read-only disk access for the Claude panel. The session may use Read, Glob and Grep only on
 * paths inside the folders in FLOWBENCH_READ_DIRS (path-separated, default none). Every path is
 * resolved (relative to the session's working folder), `..` removed, symlinks followed for the
 * longest part that exists, and compared case-insensitively on Windows. Any other tool, and any
 * path outside the folders, is refused with a message the model can act on.
 */
import { existsSync, realpathSync, statSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const READ_TOOLS = ['Read', 'Glob', 'Grep'] as const;

export type Decision = { behavior: 'allow'; updatedInput: Record<string, unknown> } | { behavior: 'deny'; message: string };

const win = process.platform === 'win32';

/** Folders from FLOWBENCH_READ_DIRS (or the given text): resolved, real, existing, unique. */
export function readDirsFrom(text: string | undefined): string[] {
  const out: string[] = [];
  for (const raw of (text ?? '').split(delimiter)) {
    const t = raw.trim();
    if (!t) continue;
    const abs = resolve(t);
    if (!existsSync(abs)) continue;
    const real = realPath(abs);
    if (!out.some((d) => same(d, real))) out.push(real);
  }
  return out;
}

const norm = (p: string): string => (win ? p.toLowerCase() : p);
const same = (a: string, b: string): boolean => norm(a) === norm(b);

/** The real path of `p`: symlinks resolved for the longest part that exists, the rest appended. */
export function realPath(p: string): string {
  let cur = resolve(p);
  const tail: string[] = [];
  for (;;) {
    if (existsSync(cur)) {
      try {
        return join(realpathSync.native(cur), ...tail.reverse());
      } catch {
        return join(cur, ...tail.reverse());
      }
    }
    const up = dirname(cur);
    if (up === cur) return resolve(p);
    tail.push(cur.slice(up.length).replace(/^[\\/]+/, ''));
    cur = up;
  }
}

/** True when `p` (already real) is `dir` or inside it. */
export function inside(dir: string, p: string): boolean {
  const rel = relative(norm(dir), norm(p));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel) && !rel.startsWith(sep + sep));
}

/** The fixed (non-glob) start of a glob pattern, e.g. "D:/pad/src/**\/*.md" → "D:/pad/src". */
function globBase(pattern: string): string {
  const parts = pattern.split(/[\\/]/);
  const fixed: string[] = [];
  for (const part of parts) {
    if (/[*?[\]{}]/.test(part)) break;
    fixed.push(part);
  }
  return fixed.join('/') || '.';
}

/** The paths a read tool call would touch, resolved against `cwd`. */
function pathsOf(tool: string, input: Record<string, unknown>, cwd: string): string[] | string {
  const str = (k: string) => (typeof input[k] === 'string' && input[k] ? (input[k] as string) : undefined);
  if (tool === 'Read') {
    const f = str('file_path');
    return f ? [resolve(cwd, f)] : 'Read needs a file_path.';
  }
  const base = resolve(cwd, str('path') ?? '.');
  if (tool === 'Glob') {
    const pattern = str('pattern') ?? '';
    return isAbsolute(pattern) ? [base, resolve(globBase(pattern))] : [base, resolve(base, globBase(pattern))];
  }
  return [base]; // Grep: its `glob` filter only narrows files under path
}

export interface ReadGuard {
  dirs: string[];
  check: (tool: string, input: Record<string, unknown>) => Decision;
}

/** A permission callback for the session: read tools inside `dirs` (or on one of `files`), nothing else. */
export function readGuard(dirs: string[], cwd: string, files: string[] = []): ReadGuard {
  const list = dirs.length ? dirs.join(', ') : 'none';
  return {
    dirs,
    check: (tool, input) => {
      if (!(READ_TOOLS as readonly string[]).includes(tool)) return { behavior: 'deny', message: `${tool} is not available here. You can only read files (Read, Glob, Grep) and edit the workflow with the flowbench tools.` };
      if (!dirs.length && !files.length) return { behavior: 'deny', message: 'No folders are open for reading. Ask the person to attach the file to their message (📎), or to start the editor with FLOWBENCH_READ_DIRS set to its folder.' };
      const paths = pathsOf(tool, input, cwd);
      if (typeof paths === 'string') return { behavior: 'deny', message: paths };
      for (const p of paths) {
        const real = realPath(p);
        if (!dirs.some((d) => inside(d, real)) && !files.some((f) => same(f, real))) {
          return { behavior: 'deny', message: `${p} is outside the folders you may read (${list}). Ask the person to attach the file (📎), or to add its folder to FLOWBENCH_READ_DIRS.` };
        }
      }
      return { behavior: 'allow', updatedInput: input };
    },
  };
}

/** The folder a read of `p` is about: `p` itself when it is a folder, else the folder holding it. */
export function folderOf(p: string): string {
  const real = realPath(p);
  try {
    if (statSync(real).isDirectory()) return real;
  } catch {
    /* a path that does not exist yet: its parent */
  }
  return dirname(real);
}

/** A file:// link as a local path (file:///D:/a%20b/c.html → D:\\a b\\c.html), or undefined. */
export function fileUrlPath(u: string): string | undefined {
  try {
    // file:///D:/x on a POSIX machine: keep the drive path as written.
    const m = /^file:\/\/\/([A-Za-z]:[\\/].*)$/.exec(u);
    if (m && !win) return decodeURIComponent(m[1]!);
    return fileURLToPath(u);
  } catch {
    return undefined;
  }
}

const TRAIL = /[.,;:!?)\]}'"`>]+$/;

/**
 * The local paths the person names in a message: file:// links, drive paths (D:\\a\\b, D:/a/b) and
 * absolute POSIX paths, as written (no check that they exist). Naming a file is consent to read it.
 */
export function pathsInMessage(text: string): string[] {
  const out: string[] = [];
  const add = (p: string | undefined) => {
    if (p && !out.includes(p)) out.push(p);
  };
  for (const m of text.matchAll(/file:\/\/[^\s"'<>`]+/gi)) add(fileUrlPath(m[0].replace(TRAIL, '')));
  const rest = text.replace(/\S*file:\/\/[^\s"'<>`]+/gi, ' ');
  for (const m of rest.matchAll(/(?:^|[\s"'`(])([A-Za-z]:[\\/][^\s"'<>|`*?]*)/g)) add(m[1]!.replace(TRAIL, ''));
  for (const m of rest.matchAll(/(?:^|[\s"'`(])(\/(?:[^\s"'<>|`*?/]+\/)*[^\s"'<>|`*?/]+)/g)) {
    const p = m[1]!.replace(TRAIL, '');
    if (p.split('/').length > 2) add(p); // "/a/b" at least: not a lone "/x" or a fraction like 1/2
  }
  return out;
}
