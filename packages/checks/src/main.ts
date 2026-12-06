/**
 * The command line of the checks: `npm run check:standard [architecture|contracts|decisions|stack|overlays]`: runs the named checks (all of them when
 * none is named); `contracts --write` keeps packages/contracts/shapes.json from the repository root, prints every finding, and exits 1 when there is one.
 * A fault in the checker exits 2 (it is thrown as a CheckFault and caught in cli.ts), so a broken checker is never read as a clean tree.
 */
import { formatFindings } from './findings.js';
import { SHAPES_FILE } from './contracts.js';
import { CHECKS, DEFAULT_BASE, notYetPresent, runCheck, shapesText, waiting, type CheckName } from './run.js';

/** Where the output goes; the command line passes the process streams, the tests a buffer. */
export interface Out {
  out(text: string): void;
  err(text: string): void;
  /** `contracts --write`: keep the shapes file (the command line writes it; the tests capture it). */
  writeShapes?(text: string): void;
  /** Where main is for the contracts check (FLOWBENCH_CONTRACTS_BASE); `origin/main` when unset. */
  base?: string;
}

function isCheck(s: string): s is CheckName {
  return (CHECKS as readonly string[]).includes(s);
}

export function main(args: readonly string[], root: string, io: Out): number {
  if (args.length === 2 && args[0] === 'contracts' && args[1] === '--write') {
    if (io.writeShapes === undefined) {
      io.err('contracts --write needs a place to write the shapes file.\n');
      return 2;
    }
    io.writeShapes(shapesText());
    io.out(`contracts: wrote ${SHAPES_FILE}\n`);
    return 0;
  }
  const unknown = args.filter((a) => !isCheck(a));
  if (unknown.length > 0) {
    io.err(`Unknown check: ${unknown.join(', ')}. The checks are ${CHECKS.join(', ')}.\n`);
    return 2;
  }
  const names = args.length > 0 ? args.filter(isCheck) : [...CHECKS];
  let failed = false;
  for (const name of names) {
    const findings = runCheck(name, root, io.base ?? DEFAULT_BASE);
    if (findings.length === 0) io.out(`${name}: clean\n`);
    else {
      failed = true;
      io.out(`${name}: ${String(findings.length)} finding${findings.length === 1 ? '' : 's'}\n${formatFindings(findings)}\n`);
    }
  }
  if (names.includes('decisions')) {
    const w = waiting(root);
    const list = (xs: readonly string[]): string => (xs.length > 0 ? ` (${xs.join(', ')})` : '');
    io.out(`waiting for assaf: ${String(w.decisions.length)} decision${w.decisions.length === 1 ? '' : 's'}${list(w.decisions)} and ${String(w.assumptions.length)} assumption${w.assumptions.length === 1 ? '' : 's'}${list(w.assumptions)}.\n`);
  }
  for (const dir of notYetPresent(root)) io.out(`note: ${dir} is in architecture.json but not in this tree yet.\n`);
  return failed ? 1 : 0;
}

