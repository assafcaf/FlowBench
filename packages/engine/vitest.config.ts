// Engineering standard R9: coverage holds at 95% of lines and 90% of branches, or the run fails.
// The simulator drives thousands of runs, which takes several times longer on Windows CI runners.
import { defineConfig } from 'vitest/config';

const slow = process.platform === 'win32';

export default defineConfig({
  test: {
    testTimeout: slow ? 60_000 : 20_000,
    coverage: { provider: 'v8', include: ['src/**/*.ts'], thresholds: { lines: 95, branches: 90, functions: 95, statements: 95 } },
  },
});
