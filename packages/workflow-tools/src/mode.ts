/**
 * The turn's mode (docs/workflow-tools-spec.md WT16): the Assistant writes `ask` or `edit` to a
 * file of the turn's own, and rewrites it when the person opens edit mode. The tools read it before
 * each edit, as a small regular file (the secret-file reader: no link, folder or device, bounded),
 * though it holds nothing secret. A file that is missing, unreadable or says anything else means the
 * turn may only read.
 */
import { readSecretFile } from '@flowbench/service-node';

/** Whether the mode file says `edit` now. Never throws. */
export function modeFromFile(path: string): () => Promise<boolean> {
  return async () => {
    try {
      return (await readSecretFile(path, false)).trim() === 'edit';
    } catch {
      return false;
    }
  };
}
