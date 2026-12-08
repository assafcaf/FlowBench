// Engineering standard R9: coverage holds at 95% of lines and 90% of branches, or the run fails.
// R8: no test here passes or fails by speed. These tests write real SQLite files with full fsync, and
// on a loaded Windows runner under coverage one took 6.3 s where it usually takes 0.5 s (2026-12-03).
// The limit below only catches a hang; it is set well past any real run, never as a budget.
import { defineConfig } from 'vitest/config';

// R8: the repo's one hang-only test limit, the same line in every package (assumption C6; `npm run check:standard` holds the standard packages to it).
const HANG_ONLY = process.platform === 'win32' ? { testTimeout: 120_000, hookTimeout: 120_000 } : { testTimeout: 30_000, hookTimeout: 30_000 };

export default defineConfig({
  test: {
    ...HANG_ONLY,
    coverage: { provider: 'v8', include: ['src/**/*.ts'], thresholds: { lines: 95, branches: 90, functions: 95, statements: 95 } },
  },
});
