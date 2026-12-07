// Root vitest config: one project per workspace (packages/*, apps/*). A workspace without its
// own vitest config runs with defaults. Per-package runs (`npm test -w <pkg>`) use the package's
// own `vitest run` and ignore this file.
//
// On Windows at most two test files run at once. Vitest's default is one per core but one (three on
// a 4-core CI runner), and some files are whole stacks: app.test.ts starts five service processes,
// start.test.ts and the engine tests drive git. A disk sync (FlushFileBuffers) then waits behind
// theirs: stack/test/front.test.ts's five tests make 108 syncs and take 120 ms on Linux; on the
// Windows runner, beside app.test.ts, they took 16.6 s (about 150 ms a sync under the neighbours'
// disk load) and one passed the 5 s limit. Fewer files at once, not a longer limit: a test slow
// because of its neighbours proves nothing more by waiting. Measured 2026-12-07 (#204); keep the cap.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: ['packages/*', 'apps/*'],
    ...(process.platform === 'win32' ? { maxWorkers: 2 } : {}),
  },
});
