import { existsSync } from 'node:fs';
import type { Plugin } from 'vite';

/**
 * Vite watches files outside its root (the workspace packages the app imports) one file at a time.
 * A file replaced by a new one (a git pull on some systems, and every `docker compose watch` sync,
 * which unpacks a tar: remove, then create) leaves that watch on the old file, so the second change
 * to it is never seen and the page keeps the old code until the server restarts. Watching the
 * folders instead sees every change, however the file was written.
 */
export function watchDirs(dirs: string[]): Plugin {
  return {
    name: 'flowbench-watch-dirs',
    apply: 'serve',
    configureServer(server) {
      const here = dirs.filter((d) => existsSync(d));
      if (here.length) server.watcher.add(here);
    },
  };
}
