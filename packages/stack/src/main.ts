/**
 * `npm run app`: FlowBench on this machine as one process (docs/cutover-spec.md §1, APP4). It reads
 * the environment (and `.env.app` in the repository root, when there is one; containers use `.env`), starts everything with
 * `startApp`, says where the web app is, and stops it all in order on Ctrl+C or SIGTERM. Wiring only:
 * every rule it relies on is proven where it lives.
 *
 * Exit codes: 78 (`EX_CONFIG`) when the runtime is too old or a required variable is missing, named;
 * 70 (`EX_SOFTWARE`) when starting failed after that, or shutdown did not finish within `SHUTDOWN_MS`;
 * 0 after an orderly shutdown.
 */
import { join } from 'node:path';
import { checkRuntime } from '@flowbench/contracts';
import { REQUIRED, startApp, toStderr } from './app.js';

const EX_CONFIG = 78;
const EX_SOFTWARE = 70;
/** How long stopping may take before the process gives up and exits 70. */
const SHUTDOWN_MS = 30_000;

async function main(): Promise<void> {
  const runtime = checkRuntime(process.versions.node);
  if (!runtime.ok) {
    toStderr(runtime.error.message);
    process.exitCode = EX_CONFIG;
    return;
  }
  const missing = REQUIRED.filter((name) => (process.env[name] ?? '') === '');
  if (missing.length > 0) {
    toStderr(`Set ${missing.join(', ')} (see .env.app.example).`);
    process.exitCode = EX_CONFIG;
    return;
  }
  const app = await startApp(process.env);
  process.stdout.write(`Gateway at ${app.urls.gateway}; the person's token is in ${join(String(process.env['FLOWBENCH_GATEWAY_DATA_DIR']), 'web.token')}.\n`);
  process.stdout.write(`FlowBench is running at ${app.urls.web} (signed in as ${app.person}). Ctrl+C stops it.\n`);

  let stopping = false;
  const stop = (signal: NodeJS.Signals): void => {
    if (stopping) return;
    stopping = true;
    toStderr(`${signal}: stopping`);
    const late = setTimeout(() => {
      toStderr(`Stopping did not finish within ${String(SHUTDOWN_MS)} ms`);
      process.exit(EX_SOFTWARE);
    }, SHUTDOWN_MS);
    late.unref();
    app.close().then(
      () => {
        clearTimeout(late);
        toStderr('stopped');
      },
      (e: unknown) => {
        toStderr('Stopping failed', e);
        process.exit(EX_SOFTWARE);
      },
    );
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

main().catch((e: unknown) => {
  toStderr('FlowBench could not start', e);
  process.exitCode = EX_SOFTWARE;
});
