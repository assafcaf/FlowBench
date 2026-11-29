/** @flowbench/cli as a library (for tests and e2e): run(argv, io) → exit code. */
export { run, type IO } from './main.js';
export { USAGE, UsageError, parseCommand, type Command } from './args.js';
export { diagnosticLine, diffLines, planLines, validateLines, whereOf } from './format.js';
export { COMPILER_VERSION, loadTree, writeTree } from './disk.js';
