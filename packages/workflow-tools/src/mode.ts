/**
 * The turn's mode (docs/workflow-tools-spec.md WT16): the Assistant writes `ask` or `edit` to a
 * file of the turn's own, and rewrites it when the person opens edit mode. The tools read it before
 * each edit. A file that is missing, unreadable or says anything else means the turn may only read.
 */
import { readFile } from 'node:fs/promises';

/** Whether the mode file says `edit` now. Never throws. */
export function modeFromFile(path: string): () => Promise<boolean> {
  return async () => {
    try {
      return (await readFile(path, 'utf8')).trim() === 'edit';
    } catch {
      return false;
    }
  };
}
