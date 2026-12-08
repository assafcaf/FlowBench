// Root vitest config: one project per workspace (packages/*, apps/*). A workspace without its
// own vitest config runs with defaults. Per-package runs (`npm test -w <pkg>`) use the package's
// own `vitest run` and ignore this file.
//
// On Windows at most two test files run at once. Vitest's default is one per core but one (three on
// a 4-core CI runner), and some files are whole stacks: app.test.ts starts five service processes,
// start.test.ts and the engine tests drive git. A disk sync (FlushFileBuffers) then waits behind
// theirs: stack/test/front.test.ts's five tests make 108 syncs and take 120 ms on Linux; on the
// Windows runner, beside app.test.ts, they took 16.6 s (about 150 ms a sync under the neighbours'
// disk load) and one passed the 5 s limit. Measured 2026-12-07 (#204); keep the cap. The cap alone was
// not enough: beside the stack package's own git-heavy files (dress, install) one open still took 6.8 s,
// so packages/stack now has the hang-only limit every package has: the one `HANG_ONLY` line in each vitest config
// (assumption C6, which took over WEB23; `npm run check:standard` holds the standard packages to it).
import { configDefaults, defineConfig } from 'vitest/config';

// The files that start whole stacks: app.test.ts starts five service processes, main.test.ts runs
// `npm run app`, start.test.ts drives git through the Gateway. They run on their own, one at a time,
// after every other file (`sequence.groupOrder` 1), on every platform, so their disk and CPU load
// never sits beside another file's 5 s limit.
const WHOLE_STACK = ['test/app.test.ts', 'test/main.test.ts', 'test/start.test.ts'];
const stack = { extends: './packages/stack/vitest.config.ts', root: './packages/stack' } as const;

export default defineConfig({
  test: {
    projects: [
      'packages/*',
      '!packages/stack',
      'apps/*',
      { ...stack, test: { name: '@flowbench/stack', exclude: [...configDefaults.exclude, ...WHOLE_STACK] } },
      { ...stack, test: { name: '@flowbench/stack (whole stack)', include: WHOLE_STACK, sequence: { groupOrder: 1 }, maxWorkers: 1 } },
    ],
    ...(process.platform === 'win32' ? { maxWorkers: 2 } : {}),
  },
});
