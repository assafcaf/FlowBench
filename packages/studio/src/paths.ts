/**
 * Read-only disk access for the Claude panel. The session may use Read, Glob and Grep only on
 * paths inside the folders in FLOWBENCH_READ_DIRS (path-separated, default none). Every path is
 * resolved (relative to the session's working folder), `..` removed, symlinks followed for the
 * longest part that exists, and compared case-insensitively on Windows. Any other tool, and any
 * path outside the folders, is refused with a message the model can act on.
 */
import { existsSync, realpathSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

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

/** A permission callback for the session: read tools inside `dirs`, nothing else. */
export function readGuard(dirs: string[], cwd: string): ReadGuard {
  const list = dirs.length ? dirs.join(', ') : 'none';
  return {
    dirs,
    check: (tool, input) => {
      if (!(READ_TOOLS as readonly string[]).includes(tool)) return { behavior: 'deny', message: `${tool} is not available here. You can only read files (Read, Glob, Grep) and edit the workflow with the flowbench tools.` };
      if (!dirs.length) return { behavior: 'deny', message: 'No folders are open for reading. Ask the person to attach the file to their message (📎), or to start the editor with FLOWBENCH_READ_DIRS set to its folder.' };
      const paths = pathsOf(tool, input, cwd);
      if (typeof paths === 'string') return { behavior: 'deny', message: paths };
      for (const p of paths) {
        if (!dirs.some((d) => inside(d, realPath(p)))) {
          return { behavior: 'deny', message: `${p} is outside the folders you may read (${list}). Ask the person to attach the file (📎), or to add its folder to FLOWBENCH_READ_DIRS.` };
        }
      }
      return { behavior: 'allow', updatedInput: input };
    },
  };
}
