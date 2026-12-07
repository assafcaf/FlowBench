// Engineering standard R9: coverage holds at 95% of lines and 90% of branches, or the run fails.
// The composition root on stdio (`src/main.ts`) is proven by starting that process; it is left out
// of the count, as every package's process root is.
import { defineConfig } from 'vitest/config';

const slow = process.platform === 'win32';

export default defineConfig({
  test: {
    testTimeout: slow ? 120_000 : 30_000,
    coverage: { provider: 'v8', include: ['src/**/*.ts'], exclude: ['src/main.ts'], thresholds: { lines: 95, branches: 90, functions: 95, statements: 95 } },
  },
});
