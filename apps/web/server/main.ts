/**
 * The web app's server in the image (ADR-0032, ADR-0054): the built app (`vite build`, apps/web/dist)
 * and what server/wire.ts answers (the Gateway door, the studio), on `FLOWBENCH_WEB_HOST`:
 * `FLOWBENCH_WEB_PORT` (default 0.0.0.0:5173: the container's own network; compose publishes it on
 * the host's loopback only). It is built into one file with the rest of the services (docker/build.mjs);
 * no Vite, tsx or esbuild runs. Vite's dev server is only for development (compose.dev.yaml, npm run dev).
 *
 * Requests are answered only for the host names a page of this machine uses (localhost, 127.0.0.1,
 * ::1) and `FLOWBENCH_WEB_ALLOWED_HOSTS` (`web`, the name the Gateway reaches it by), as Vite's dev
 * server did: a page on another site can't reach it by a DNS name pointed at this machine.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { delimiter, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readRepos } from '@flowbench/stack';
import { checkSetup, dropFirst } from '@flowbench/service-node';
import { hostAllowed, serveFile, staticFile } from './static.js';
import { claudeHandler, servicesOn, wireServices } from './wire.js';

/** How a person adds a repository to FlowBench on containers: the repositories folder and its names (docs/docker.md). */
export const ADD_REPO_HOW = 'Add a repository by putting it in FlowBench\'s repositories folder (FLOWBENCH_REPOS_DIR) with FLOWBENCH_REPOS_ROOT set, or by naming it in FLOWBENCH_ENGINE_REPOS and running docker compose up -d again.';

/** The web app's server version, as `/readyz` of a refusing server names it. */
const WEB_VERSION = '0.1.0';

async function main(): Promise<void> {
  if (!dropFirst('web app')) return;
  const env = process.env;
  // ADR-0055 item 5, QA P16-1: under a setup older or newer than this code the app is still served; the services refuse new work and the page shows a banner
  const log = (what: string): void => void process.stderr.write(`${JSON.stringify({ at: new Date().toISOString(), level: 'error', what })}\n`);
  if ((await checkSetup({ service: 'web', version: WEB_VERSION, env, prefix: 'FLOWBENCH_WEB_', host: '0.0.0.0', port: 5173, log })) === 'refused') return;
  try {
    const repos = readRepos(env['FLOWBENCH_ENGINE_REPOS']);
    // the folders runs start in, and the Run dialog's words for adding a repository here
    env['FLOWBENCH_READ_DIRS'] ??= Object.values(repos).join(delimiter);
    env['FLOWBENCH_ADD_REPO_HOW'] ??= ADD_REPO_HOW;
  } catch (e) {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = 78;
    return;
  }
  const dist = resolve(env['FLOWBENCH_WEB_DIST'] ?? fileURLToPath(new URL('../../../apps/web/dist', import.meta.url)));
  if (staticFile(dist, '/') === undefined) {
    process.stderr.write(`The built web app is not in ${dist} (FLOWBENCH_WEB_DIST): build it with npm run build -w apps/web.\n`);
    process.exitCode = 78;
    return;
  }
  const allowed = (env['FLOWBENCH_WEB_ALLOWED_HOSTS'] ?? '').split(',').map((h) => h.trim()).filter(Boolean);
  const report = (what: string, e: unknown): void => void process.stderr.write(`${JSON.stringify({ at: new Date().toISOString(), level: 'error', what, error: e instanceof Error ? e.message : String(e) })}\n`);
  const wired = servicesOn(env) ? wireServices(report, env) : undefined;
  const claude = env['FLOWBENCH_CLAUDE'] === 'off' ? undefined : claudeHandler({ ...(env['FLOWBENCH_CLAUDE_MODEL'] ? { model: env['FLOWBENCH_CLAUDE_MODEL'] } : {}), ...(wired ? { wired } : {}) });
  const fail = (res: ServerResponse, status: number, text: string): void => {
    if (res.headersSent) return void res.end();
    res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(text);
  };
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (!hostAllowed(req.headers.host, allowed)) return fail(res, 403, 'This host is not allowed.');
    const url = req.url ?? '/';
    const next = (e?: unknown): void => {
      if (e !== undefined) report(`${req.method ?? 'GET'} ${url}`, e);
      fail(res, e === undefined ? 404 : 500, e === undefined ? 'Not found.' : 'The server failed.');
    };
    if (url.startsWith('/__flowbench/gateway')) return wired ? wired.door(req, res, next) : next();
    if (url.startsWith('/__flowbench/claude')) return claude ? void claude(req, res, next).catch(next) : next();
    if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'Only GET here.');
    const file = staticFile(dist, url);
    return file === undefined ? fail(res, 404, 'Not found.') : serveFile(res, file);
  });
  const host = env['FLOWBENCH_WEB_HOST'] ?? '0.0.0.0';
  const port = Number(env['FLOWBENCH_WEB_PORT'] ?? '5173');
  server.listen(port, host, () => {
    process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), level: 'info', what: 'listening', url: `http://${host}:${String(port)}` })}\n`);
  });
  for (const s of ['SIGTERM', 'SIGINT'] as const)
    process.on(s, () => {
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 5000).unref();
    });
}

void main();
