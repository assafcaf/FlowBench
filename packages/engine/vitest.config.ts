// Engineering standard R9: coverage holds at 95% of lines and 90% of branches, or the run fails.
// The simulator drives thousands of runs, which takes several times longer on Windows CI runners.
import { defineConfig } from 'vitest/config';

// R8: the repo's one hang-only test limit, the same line in every package (assumption C6; `npm run check:standard` holds the standard packages to it).
const HANG_ONLY = process.platform === 'win32' ? { testTimeout: 120_000, hookTimeout: 120_000 } : { testTimeout: 30_000, hookTimeout: 30_000 };

export default defineConfig({
  test: {
    ...HANG_ONLY,
    coverage: { provider: 'v8', include: ['src/**/*.ts'], thresholds: { lines: 95, branches: 90, functions: 95, statements: 95 } },
  },
});
