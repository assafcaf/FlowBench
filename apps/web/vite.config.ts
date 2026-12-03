/// <reference types="vitest/config" />
import { defineConfig, type Plugin, type ViteDevServer } from 'vite';
import react from '@vitejs/plugin-react';
import type { EngineReader } from '@flowbench/studio';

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
      // the agent never works with rules older than the editor's. Never while a turn is running:
      // its permission questions live in the loaded handler. Nor while a workflow run's turn is in
      // flight: the studio counts those in globalThis.__flowbenchBusy (design §3.5).
      let stale = false;
      let running = 0;
      server.watcher.on('change', (file) => {
        if (/[\\/]packages[\\/][^\\/]+[\\/]src[\\/]/.test(file) || /[\\/]skills[\\/]/.test(file)) stale = true;
      });
      server.middlewares.use((req, res, next) => {
        if (!req.url?.startsWith('/__flowbench/claude')) return next();
        if (stale && running === 0 && !runsBusy()) {
          stale = false;
          handler = undefined;
          server.environments?.ssr?.moduleGraph.invalidateAll();
          server.config.logger.info('flowbench: server code changed; reloaded the agent panel\'s server.', { timestamp: true });
        }
        if (req.url.startsWith('/__flowbench/claude/turn')) {
          running++;
          let ended = false;
          const end = () => {
            if (ended) return;
            ended = true;
            running = Math.max(0, running - 1);
          };
          res.once('finish', end);
          res.once('close', end);
          req.once('close', () => {
            if (res.writableEnded) end();
          });
        }
        handler ??= server.ssrLoadModule('@flowbench/studio').then(async (m) => {
          const wired = servicesOn() ? await services(server) : undefined;
          return m.claudeMiddleware({ ...(model ? { model } : {}), ...(wired ? { start: wired.start, engine: wired.engine } : {}) });
        });
        handler.then((h) => h(req, res, next)).catch(next);
      });
    },
  };
}

/**
 * The web app on the services (docs/cutover-spec.md): with FLOWBENCH_GATEWAY_URL and
 * FLOWBENCH_WEB_TOKEN_FILE set, `/__flowbench/gateway/*` is passed to the Gateway with the person's
 * session, which only this server holds, and the Run dialog's start goes to the engine through the
 * Gateway (FLOWBENCH_ENGINE_REPOS names the repositories). Loaded through Vite like the panel.
 */
type Middleware = (req: unknown, res: unknown, next: (e?: unknown) => void) => void;
type Wired = {
  door: Middleware;
  start: (s: { dir: string; project: string; version: number; inputs: Record<string, string>; params: Record<string, string>; continues?: { run: string; commit: string; carry: string[]; base: string } }) => Promise<string>;
  /** What continuing a run reads through the Gateway (docs/runs-update.md). */
  engine: EngineReader;
};
const servicesOn = (): boolean => !!process.env.FLOWBENCH_GATEWAY_URL && !!process.env.FLOWBENCH_WEB_TOKEN_FILE;
let wired: Promise<Wired> | undefined;
function services(server: ViteDevServer): Promise<Wired> {
  return (wired ??= Promise.all([server.ssrLoadModule('@flowbench/stack'), server.ssrLoadModule('@flowbench/service-node'), import('node:crypto')]).then(([stack, node, crypto]) => {
    const gateway = String(process.env.FLOWBENCH_GATEWAY_URL).replace(/\/$/, '');
    const tokenFile = String(process.env.FLOWBENCH_WEB_TOKEN_FILE);
    const token = () => node.readSecretFile(tokenFile, process.platform !== 'win32');
    const keeper = stack.sessionKeeper({ gateway, token });
    const repos = stack.readRepos(process.env.FLOWBENCH_ENGINE_REPOS);
    const report = (what: string, e: unknown) => server.config.logger.error(`flowbench door: ${what}: ${e instanceof Error ? e.message : String(e)}`);
    return {
      door: stack.gatewayDoor({ prefix: '/__flowbench/gateway', gateway, token, keeper, report }),
      start: stack.engineStart({ gateway, keeper, repos, random: () => crypto.randomBytes(6).toString('hex'), key: () => crypto.randomUUID() }),
      engine: stack.engineRuns({ gateway, keeper, repos }),
    };
  }));
}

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
  plugins: [react(), gatewayDoor(), claudePanel()],
  base: './',
  // several dev servers on one machine (the UI tests start one per stack) each keep their own dependency cache
  ...(process.env.FLOWBENCH_VITE_CACHE_DIR ? { cacheDir: process.env.FLOWBENCH_VITE_CACHE_DIR } : {}),
  build: { outDir: 'dist', chunkSizeWarningLimit: 1500 },
  // Saved Claude panel chats are data, not source: writing them must never reload the page.
  server: { watch: { ignored: ['**/.flowbench/**', '**/.work/**'] } },
  test: {
    name: 'web',
    environment: 'node',
    include: ['test/**/*.test.{ts,tsx}'],
  },
});
