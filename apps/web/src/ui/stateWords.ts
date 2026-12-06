/**
 * The one source of state words (round 3, content-design F1): status, version and draft say the
 * same thing in the same words wherever they appear. Status: "No errors" / "n errors" /
 * "n warnings". Version: "vN". Draft: "Draft · n changes". The lock has no words: an Edit button.
 */
const count = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

export const errorsWord = (n: number): string => count(n, 'error');
export const warningsWord = (n: number): string => count(n, 'warning');

export const todosWord = (n: number): string => count(n, 'to-do');

/**
 * "2 errors · 1 warning", "1 to-do", "1 warning", or "No errors" when there is nothing to report.
 * `todos`: what keeps a version from running that is not an error yet (F31, F32: a workflow with no
 * step, a task not written). Counted only while there is no error, so one answer is given: the
 * drawer, Run, Save version and the Run dialog say the same to-do (QA phase 6).
 */
export function statusWords(errors: number, warnings: number, todos = 0): string {
  const parts = [errors ? errorsWord(errors) : todos ? todosWord(todos) : '', warnings ? warningsWord(warnings) : ''].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'No errors';
}

/** True when a status is worth showing outside its one home (errors or warnings). */
export const hasProblems = (errors: number, warnings: number): boolean => errors + warnings > 0;

export const versionWord = (n: number): string => `v${n}`;

/** The draft chip: "Draft · 3 changes", or "Draft" before the first change. */
export const draftWords = (changes: number): string => (changes ? `Draft · ${count(changes, 'change')}` : 'Draft');

export const EDIT = 'Edit';
export const SAVE_VERSION = 'Save version';
export const DISCARD_DRAFT = 'Discard draft';
