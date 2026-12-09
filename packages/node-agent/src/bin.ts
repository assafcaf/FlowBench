/**
 * `flowbench-node`: the composition root. It hands the real machine (arguments, environment, home
 * folder, network, terminal) to `runCli`. Wiring only: every rule is proven in `cli.ts`.
 */
import { homedir } from 'node:os';
import { runCli } from './cli.js';

runCli(process.argv.slice(2), {
  env: process.env,
  home: homedir,
  fetch,
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
}).then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    process.stderr.write(`flowbench-node failed: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = 70;
  },
);
