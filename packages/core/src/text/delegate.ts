import { must } from '../fault.js';
/**
 * A script body that only hands off to a file somewhere in the repository (`exec .pad/x.sh "$@"`)
 * carries none of the real logic: the harness ships the wrapper, not the file it calls. F19
 * warns about it and the Library offers to bring the file in. Pure text check, no disk.
 */

/** Lines that set the shell up and carry no logic of their own. */
const SETUP = /^(set\s+-[a-z]+(\s+\w+)*|cd\s+.*|export\s+\w+=.*|IFS=.*)$/;
/** One call: optional exec, optional interpreter, a relative path, any arguments. */
const CALL = /^(?:exec\s+)?(?:(?:bash|sh|zsh|python3?|node|deno|npx\s+tsx|tsx)\s+)?("?)((?:\.{0,2}\/)?[A-Za-z0-9_.@-]+(?:\/[A-Za-z0-9_.@-]+)+)\1(?:\s.*)?$/;

/**
 * The files a script body only runs, one after another (`a.sh && b.sh`, or one call per line),
 * if that is all it does; undefined when it has real logic or calls something the harness itself
 * ships (under `.flowbench/`).
 */
export function delegatedPaths(body: string): string[] | undefined {
  const lines = body
    .split('\n')
    .flatMap((l) => l.split(/\s*(?:&&|;)\s*/))
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && !SETUP.test(l));
  if (!lines.length) return undefined;
  const paths: string[] = [];
  for (const line of lines) {
    const m = CALL.exec(line);
    if (!m) return undefined;
    const path = must(m[2], 'm[2]').replace(/^\.\//, '');
    if (path.startsWith('.flowbench/') || path.startsWith('/')) return undefined;
    paths.push(path);
  }
  return paths;
}

/** The first file a wrapper-only script body runs (see `delegatedPaths`). */
export function delegatedPath(body: string): string | undefined {
  return delegatedPaths(body)?.[0];
}
