/**
 * The web app's process in dev mode (compose.dev.yaml): Vite's dev server in apps/web, which
 * hot-reloads the page. The image itself serves the built app (apps/web/server/main.ts). Vite's server its door on the Gateway (`FLOWBENCH_GATEWAY_URL`, `FLOWBENCH_WEB_TOKEN_FILE`), on
 * `FLOWBENCH_WEB_HOST`:`FLOWBENCH_WEB_PORT` (default 0.0.0.0:5173: the container's own network;
 * the compose file publishes it on the host's loopback only). The folders runs start in are the
 * engine's repositories (`FLOWBENCH_ENGINE_REPOS`), as in `startApp`, and those in the
 * repositories folder (`FLOWBENCH_REPOS_ROOT`, ADR-0044), which the studio reads live. Signals pass to the server;
 * its exit code is this process's. Wiring only: proven by the compose smoke test (tests/docker).
 */
import { spawn } from 'node:child_process';
import { delimiter, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkSetup, dropFirst } from '@flowbench/service-node';
import { readRepos } from './start.js';

/** How a person adds a repository to FlowBench on containers: the repositories folder and its names (docs/docker.md). */
export const ADD_REPO_HOW = 'Add a repository by putting it in FlowBench\'s repositories folder (FLOWBENCH_REPOS_DIR) with FLOWBENCH_REPOS_ROOT set, or by naming it in FLOWBENCH_ENGINE_REPOS and running docker compose up -d again.';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..');

// started as root in a container: become the user first; the server it starts runs as that user (ADR-0054)
if (!dropFirst('web app')) process.exit(78);
// ADR-0055 item 5, QA P16-1: under a setup older or newer than this code the app is still served; the services refuse new work and the page shows a banner
const log = (what: string): void => void process.stderr.write(`${JSON.stringify({ at: new Date().toISOString(), level: 'error', what })}\n`);
if ((await checkSetup({ service: 'web', version: '0.1.0', env: process.env, prefix: 'FLOWBENCH_WEB_', host: '0.0.0.0', port: 5173, log })) === 'refused') process.exit(0);

let repos: Record<string, string>;
try {
  repos = readRepos(process.env['FLOWBENCH_ENGINE_REPOS']);
} catch (e) {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(78);
}
const host = process.env['FLOWBENCH_WEB_HOST'] ?? '0.0.0.0';
const port = process.env['FLOWBENCH_WEB_PORT'] ?? '5173';
// the config is loaded through tsx (`native`), not bundled into a file written beside it: the
// server runs as the repositories folder's owner (ADR-0054), who may not write in the image's /app
const web = spawn(process.execPath, ['--import', 'tsx', join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), '--configLoader', 'native', '--port', port, '--strictPort', '--host', host], {
  cwd: join(ROOT, 'apps', 'web'),
  stdio: 'inherit',
  env: {
    ...process.env,
    BROWSER: 'none',
    FLOWBENCH_READ_DIRS: process.env['FLOWBENCH_READ_DIRS'] ?? Object.values(repos).join(delimiter),
    // the Run dialog's words for adding a repository here (nothing is uploaded or cloned: docs/docker.md)
    FLOWBENCH_ADD_REPO_HOW: process.env['FLOWBENCH_ADD_REPO_HOW'] ?? ADD_REPO_HOW,
  },
});
for (const s of ['SIGTERM', 'SIGINT'] as const)
  process.on(s, () => {
    web.kill(s);
  });
web.on('exit', (code, signal) => {
  process.exitCode = code ?? (signal === null ? 70 : 0);
});
web.on('error', (e) => {
  process.stderr.write(`The web app's server could not start: ${e.message}\n`);
  process.exitCode = 70;
});
