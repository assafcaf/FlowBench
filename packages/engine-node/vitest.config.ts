// Engineering standard R9: coverage holds at 95% of lines and 90% of branches, or the run fails.
// These tests run git and bash many times; both start about ten times slower on Windows.
import { defineConfig } from 'vitest/config';

const slow = process.platform === 'win32';

export default defineConfig({
  test: {
    testTimeout: slow ? 120_000 : 30_000,
    coverage: { provider: 'v8', include: ['src/**/*.ts'], thresholds: { lines: 95, branches: 90, functions: 95, statements: 95 } },
  },
});
