// Engineering standard R9: coverage holds at 95% of lines and 90% of branches, or the run fails.
// R8: no test here passes or fails by speed. These tests write real SQLite files with full fsync, and
// on a loaded Windows runner under coverage one took 6.3 s where it usually takes 0.5 s (2026-12-03).
// The limit below only catches a hang; it is set well past any real run, never as a budget.
import { defineConfig } from 'vitest/config';

const slow = process.platform === 'win32';

export default defineConfig({
  test: {
    testTimeout: slow ? 120_000 : 30_000,
    coverage: { provider: 'v8', include: ['src/**/*.ts'], thresholds: { lines: 95, branches: 90, functions: 95, statements: 95 } },
  },
});
