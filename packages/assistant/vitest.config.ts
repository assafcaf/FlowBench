// Engineering standard R9: coverage holds at 95% of lines and 90% of branches, or the run fails.
// `main.ts` is the composition root: it is proven by starting the real process (test/process.test.ts),
// which coverage cannot see inside, so it is left out of the count and kept to wiring only.
import { defineConfig } from 'vitest/config';

const slow = process.platform === 'win32';

export default defineConfig({
  test: {
    testTimeout: slow ? 120_000 : 30_000,
    coverage: { provider: 'v8', include: ['src/**/*.ts'], exclude: ['src/main.ts'], thresholds: { lines: 95, branches: 90, functions: 95, statements: 95 } },
  },
});
