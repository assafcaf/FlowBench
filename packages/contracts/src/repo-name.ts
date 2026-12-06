/**
 * The one rule for a repository's name in the repositories folder (ADR-0044): the web app checks
 * it as you type and the server checks it again, with the same words, so the two never disagree.
 * The name is the folder's name, the same on every OS.
 */

/** Letters, digits, `.`, `_`, `-`, 1 to 100 long; never starts with a dot, so `.` and `..` never match. */
export const REPO_FOLDER_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;
/** Windows device names, which no folder may take. */
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

/** What a name may be, said once for every message that refuses one. */
export const REPO_NAME_RULE = 'Use letters, digits, dots, dashes or underscores, starting with a letter, digit or underscore.';

/** Why `name` cannot name a new repository (undefined: it can). `taken`: the names already there (any case). */
export function repoNameProblem(name: string, taken: readonly string[] = []): string | undefined {
  const n = name.trim();
  if (n === '') return 'Give it a name.';
  if (!REPO_FOLDER_NAME.test(n) || n.endsWith('.')) return REPO_NAME_RULE;
  if (RESERVED.test(n)) return `${n} is a name Windows keeps for itself. Pick another.`;
  const low = n.toLowerCase();
  if (taken.some((t) => t.toLowerCase() === low)) return `There is already a repository named ${n}.`;
  return undefined;
}

/** Whether `name` may name a repository in the folder. */
export const repoFolderName = (name: string): boolean => repoNameProblem(name) === undefined && name === name.trim();
