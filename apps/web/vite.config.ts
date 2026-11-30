/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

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
        handler ??= server.ssrLoadModule('@flowbench/studio').then((m) => m.claudeMiddleware(model ? { model } : {}));
        handler.then((h) => h(req, res, next)).catch(next);
      });
    },
  };
}

// The web app runs @flowbench/core in the browser. Workspace packages export their TS sources,
// so Vite compiles them with the app; `.js` specifiers in core resolve to the `.ts` files.
export default defineConfig({
  plugins: [react(), claudePanel()],
  base: './',
  build: { outDir: 'dist', chunkSizeWarningLimit: 1500 },
  // Saved Claude panel chats are data, not source: writing them must never reload the page.
  server: { watch: { ignored: ['**/.flowbench/**', '**/.work/**'] } },
  test: {
    name: 'web',
    environment: 'node',
    include: ['test/**/*.test.{ts,tsx}'],
  },
});
