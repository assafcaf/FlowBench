/** Entry point of dist/cli.js (the `flowbench` bin). */
import { run } from './main.js';

// `flowbench diff a b | head`: a closed pipe ends the output quietly.
for (const s of [process.stdout, process.stderr])
  s.on('error', (e: NodeJS.ErrnoException) => {
    if (e.code === 'EPIPE') process.exit(process.exitCode ?? 0);
    throw e;
  });

try {
  process.exitCode = await run(process.argv.slice(2));
} catch (e) {
  console.error(`flowbench: ${(e as Error).message}`);
  process.exitCode = 1;
}
