/**
 * `keys`: makes the service tokens the containers share (ADR-0032) in `FLOWBENCH_KEYS_DIR`, once;
 * a second run keeps them. The compose file runs it before any service starts. Exit codes: 0 done,
 * 78 (`EX_CONFIG`) no absolute folder, 70 (`EX_SOFTWARE`) the folder cannot be written.
 */
import { isAbsolute } from 'node:path';
import { dropFirst } from '@flowbench/service-node';
import { ensureKeys } from './keys.js';

const dir = process.env['FLOWBENCH_KEYS_DIR'];
if (!dropFirst('keys job')) {
  // could not become the user it was named (FLOWBENCH_RUN_AS): said, exit 78
} else if (dir === undefined || !isAbsolute(dir)) {
  process.stderr.write('Set FLOWBENCH_KEYS_DIR to the folder for the service tokens (an absolute path).\n');
  process.exitCode = 78;
} else {
  ensureKeys(dir).then(
    (made) => {
      process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), level: 'info', what: made.length > 0 ? 'made' : 'kept', files: made.length })}\n`);
    },
    (e: unknown) => {
      process.stderr.write(`The service tokens cannot be made in ${dir}: ${e instanceof Error ? e.message : String(e)}\n`);
      process.exitCode = 70;
    },
  );
}
