/**
 * Entry point: `npm run check:standard [architecture|contracts|decisions|deployment|stack|overlays|reasons]` (see main.ts). The repository
 * root is found from this file's place, never from the caller's working directory. This file only
 * wires the process to `main`, so it is the one file of the package left out of coverage.
 */
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { CheckFault } from './findings.js';
import { main } from './main.js';

const root = resolve(import.meta.dirname, '..', '..', '..');
try {
  process.exitCode = main(process.argv.slice(2), root, {
    out: (t) => {
      process.stdout.write(t);
    },
    err: (t) => {
      process.stderr.write(t);
    },
    writeShapes: (t) => {
      writeFileSync(join(root, 'packages', 'contracts', 'shapes.json'), t);
    },
    ...(process.env['FLOWBENCH_CONTRACTS_BASE'] ? { base: process.env['FLOWBENCH_CONTRACTS_BASE'] } : {}),
  });
} catch (e) {
  if (!(e instanceof CheckFault)) throw e;
  process.stderr.write(`The check could not run: ${e.message}\n`);
  process.exitCode = 2;
}
