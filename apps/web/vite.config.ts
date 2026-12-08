/// <reference types="vitest/config" />
import { defineConfig, type Plugin, type ViteDevServer } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { watchDirs } from './vite-watch';

/** Run turns in flight (packages/studio/src/runs increments it around each turn). */
export const runsBusy = (): boolean => Number((globalThis as { __flowbenchBusy?: unknown }).__flowbenchBusy ?? 0) > 0;

/**
 * The server-side code this dev server runs (server/wire.ts: the Gateway door, the Run dialog's
 * start, the Claude panel's studio; workspace packages loaded through Vite) is loaded once, and
 * loaded again before the next request after any of its sources changes (an edit, a git pull, a
 * `docker compose watch` sync). So an update reaches this server like every other FlowBench
 * process (ADR-0055), and the web app never answers with code older than the services it talks
 * to. Never while a workflow run's turn is in flight: the studio counts those in
 * globalThis.__flowbenchBusy (design §3.5); the reload waits for the next request after they end.
 */
let serverStale = false;
let panel: Promise<(req: unknown, res: unknown, next: (e?: unknown) => void) => Promise<void>> | undefined;
const SERVER_SOURCE = /[\\/]packages[\\/][^\\/]+[\\/]src[\\/]|[\\/]skills[\\/]|[\\/]apps[\\/]web[\\/]server[\\/]/;

/** Load the server code again if a source changed since it was loaded and no run turn is in flight. */
function freshServerCode(server: ViteDevServer): void {
  if (!serverStale || runsBusy()) return;
  serverStale = false;
  panel = undefined;
  wired = undefined;
  server.environments?.ssr?.moduleGraph.invalidateAll();
  server.config.logger.info('flowbench: server code changed; loaded it again (Gateway door, Run dialog, agent panel).', { timestamp: true });
}

function serverCode(): Plugin {
  return {
    name: 'flowbench-server-code',
    apply: 'serve',
    configureServer(server) {
      for (const e of ['add', 'change', 'unlink'] as const)
        server.watcher.on(e, (file) => {
          if (SERVER_SOURCE.test(file)) serverStale = true;
        });
    },
  };
}

/**
 * The Claude panel's local server (packages/studio) on the dev server. It is loaded through
 * Vite on the first panel request (the workspace packages ship TypeScript), so the config itself
 * stays plain. FLOWBENCH_CLAUDE=off leaves it out; FLOWBENCH_CLAUDE_MODEL picks the model.
 */
function claudePanel(): Plugin {
  return {
    name: 'flowbench-claude-panel',
    apply: 'serve',
    configureServer(server) {
      if (process.env.FLOWBENCH_CLAUDE === 'off') return;
      const model = process.env.FLOWBENCH_CLAUDE_MODEL;
      server.middlewares.use((req, res, next) => {
        if (!req.url?.startsWith('/__flowbench/claude')) return next();
        freshServerCode(server);
        panel ??= wire(server).then(async (m) => m.claudeHandler({ ...(model ? { model } : {}), ...(m.servicesOn() ? { wired: await services(server) } : {}) }));
        panel.then((h) => h(req, res, next)).catch(next);
      });
    },
  };
}

/**
 * The web app on the services (docs/cutover-spec.md): the door to the Gateway and the engine's
 * start, wired in server/wire.ts (the image's server, server/main.ts, wires the same). Loaded
 * through Vite like the panel, so a source change reloads it.
 */
type Mw = (req: unknown, res: unknown, next: (e?: unknown) => void) => void;
/** server/wire.ts as this config sees it (its own types live in server/, which compiles for Node, not the page). */
type Wire = {
  servicesOn: () => boolean;
  wireServices: (report: (what: string, e: unknown) => void) => { door: Mw };
  claudeHandler: (o: { model?: string; wired?: { door: Mw } }) => (req: unknown, res: unknown, next: (e?: unknown) => void) => Promise<void>;
};
const WIRE = fileURLToPath(new URL('./server/wire.ts', import.meta.url));
const wire = (server: ViteDevServer): Promise<Wire> => server.ssrLoadModule(WIRE) as unknown as Promise<Wire>;
let wired: { door: Mw } | undefined;
async function services(server: ViteDevServer): Promise<{ door: Mw }> {
  const m = await wire(server);
  return (wired ??= m.wireServices((what, e) => server.config.logger.error(`flowbench door: ${what}: ${e instanceof Error ? e.message : String(e)}`)));
}
const servicesOn = (): boolean => !!process.env.FLOWBENCH_GATEWAY_URL && !!process.env.FLOWBENCH_WEB_TOKEN_FILE;

function gatewayDoor(): Plugin {
  return {
    name: 'flowbench-gateway-door',
    apply: 'serve',
    configureServer(server) {
      if (!servicesOn()) return;
      server.middlewares.use((req, res, next) => {
        if (!req.url?.startsWith('/__flowbench/gateway')) return next();
        freshServerCode(server);
        services(server).then((w) => w.door(req, res, next)).catch(next);
      });
    },
  };
}

/**
 * P16: the one stdout line a FlowBench server writes once it listens, with its URL. `startApp`
 * (packages/stack) runs this server on `--port 0` and learns the port from this line: the server
 * binds its own port, nobody picks one for it and hands it over (FLOW-131).
 */
function listeningLine(): Plugin {
  return {
    name: 'flowbench-listening-line',
    apply: 'serve',
    configureServer(server) {
      const http = server.httpServer;
      http?.once('listening', () => {
        const a = http.address();
        if (a === null || typeof a === 'string') return;
        const host = a.family === 'IPv6' ? `[${a.address}]` : a.address;
        process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), level: 'info', what: 'listening', url: `http://${host}:${String(a.port)}` })}\n`);
      });
    },
  };
}

// R8: the repo's one hang-only test limit, the same line in every package (assumption C6; `npm run check:standard` holds the standard packages to it).
const HANG_ONLY = process.platform === 'win32' ? { testTimeout: 120_000, hookTimeout: 120_000 } : { testTimeout: 30_000, hookTimeout: 30_000 };

// The web app runs @flowbench/core in the browser. Workspace packages export their TS sources,
// so Vite compiles them with the app; `.js` specifiers in core resolve to the `.ts` files.
export default defineConfig({
  // the workspace packages the app compiles from source: watched by folder (vite-watch.ts)
  plugins: [react(), listeningLine(), serverCode(), gatewayDoor(), claudePanel(), watchDirs([fileURLToPath(new URL('../../packages', import.meta.url))])],
  base: './',
  // several dev servers on one machine (the UI tests start one per stack) each keep their own dependency cache
  ...(process.env.FLOWBENCH_VITE_CACHE_DIR ? { cacheDir: process.env.FLOWBENCH_VITE_CACHE_DIR } : {}),
  build: { outDir: 'dist', chunkSizeWarningLimit: 1500 },
  // Saved Claude panel chats are data, not source: writing them must never reload the page.
  // ADR-0033: the Gateway may reach the launcher by a name of its network (`web` in compose); Vite answers only host names it allows
  server: { watch: { ignored: ['**/.flowbench/**', '**/.work/**'] }, ...(process.env.FLOWBENCH_WEB_ALLOWED_HOSTS ? { allowedHosts: process.env.FLOWBENCH_WEB_ALLOWED_HOSTS.split(',') } : {}) },
  test: {
    name: 'web',
    ...HANG_ONLY,
    environment: 'node',
    include: ['test/**/*.test.{ts,tsx}'],
  },
});
