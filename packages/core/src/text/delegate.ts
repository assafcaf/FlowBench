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
 * The path a script body only runs, if that is all it does; undefined when it has real logic
 * or calls something the harness itself ships (under `.claude/flowbench/`).
 */
export function delegatedPath(body: string): string | undefined {
  const lines = body
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && !SETUP.test(l));
  if (lines.length !== 1) return undefined;
  const m = CALL.exec(lines[0]!);
  if (!m) return undefined;
  const path = m[2]!.replace(/^\.\//, '');
  if (path.startsWith('.claude/flowbench/') || path.startsWith('/')) return undefined;
  return path;
}
