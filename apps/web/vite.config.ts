/// <reference types="vitest/config" />
import { defineConfig, type Plugin, type ViteDevServer } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { watchDirs } from './vite-watch';

/**
 * The Claude panel's local server (packages/studio) on the dev server. It is loaded through
 * Vite on the first panel request (the workspace packages ship TypeScript), so the config itself
 * stays plain. FLOWBENCH_CLAUDE=off leaves it out; FLOWBENCH_CLAUDE_MODEL picks the model.
 */
/** Run turns in flight (packages/studio/src/runs increments it around each turn). */
export const runsBusy = (): boolean => Number((globalThis as { __flowbenchBusy?: unknown }).__flowbenchBusy ?? 0) > 0;

function claudePanel(): Plugin {
  return {
    name: 'flowbench-claude-panel',
    apply: 'serve',
    configureServer(server) {
      if (process.env.FLOWBENCH_CLAUDE === 'off') return;
      const model = process.env.FLOWBENCH_CLAUDE_MODEL;
      let handler: Promise<(req: unknown, res: unknown, next: (e?: unknown) => void) => Promise<void>> | undefined;
      // The server code (studio, the flowbench tools, core) is loaded once. When any workspace
      // package source changes (an edit, a git pull), load it again before the next request, so
      // the agent never works with rules older than the editor's. Never while a workflow run's
      // turn is in flight: the studio counts those in globalThis.__flowbenchBusy (design §3.5).
      let stale = false;
      server.watcher.on('change', (file) => {
        if (/[\\/]packages[\\/][^\\/]+[\\/]src[\\/]/.test(file) || /[\\/]skills[\\/]/.test(file)) stale = true;
      });
      server.middlewares.use((req, res, next) => {
        if (!req.url?.startsWith('/__flowbench/claude')) return next();
        if (stale && !runsBusy()) {
          stale = false;
          handler = undefined;
          server.environments?.ssr?.moduleGraph.invalidateAll();
          server.config.logger.info('flowbench: server code changed; reloaded the agent panel\'s server.', { timestamp: true });
        }
        handler ??= wire(server).then(async (m) => m.claudeHandler({ ...(model ? { model } : {}), ...(m.servicesOn() ? { wired: await services(server) } : {}) }));
        handler.then((h) => h(req, res, next)).catch(next);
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
        services(server).then((w) => w.door(req, res, next)).catch(next);
      });
    },
  };
}

// The web app runs @flowbench/core in the browser. Workspace packages export their TS sources,
// so Vite compiles them with the app; `.js` specifiers in core resolve to the `.ts` files.
export default defineConfig({
  // the workspace packages the app compiles from source: watched by folder (vite-watch.ts)
  plugins: [react(), gatewayDoor(), claudePanel(), watchDirs([fileURLToPath(new URL('../../packages', import.meta.url))])],
  base: './',
  // several dev servers on one machine (the UI tests start one per stack) each keep their own dependency cache
  ...(process.env.FLOWBENCH_VITE_CACHE_DIR ? { cacheDir: process.env.FLOWBENCH_VITE_CACHE_DIR } : {}),
  build: { outDir: 'dist', chunkSizeWarningLimit: 1500 },
  // Saved Claude panel chats are data, not source: writing them must never reload the page.
  // ADR-0033: the Gateway may reach the launcher by a name of its network (`web` in compose); Vite answers only host names it allows
  server: { watch: { ignored: ['**/.flowbench/**', '**/.work/**'] }, ...(process.env.FLOWBENCH_WEB_ALLOWED_HOSTS ? { allowedHosts: process.env.FLOWBENCH_WEB_ALLOWED_HOSTS.split(',') } : {}) },
  test: {
    name: 'web',
    environment: 'node',
    include: ['test/**/*.test.{ts,tsx}'],
  },
});
