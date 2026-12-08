// Engineering standard R9: coverage holds at 95% of lines and 90% of branches, or the run fails.
// The composition root on stdio (`src/main.ts`) is proven by starting that process; it is left out
// of the count, as every package's process root is.
import { defineConfig } from 'vitest/config';

// R8: the repo's one hang-only test limit, the same line in every package (assumption C6; `npm run check:standard` holds the standard packages to it).
const HANG_ONLY = process.platform === 'win32' ? { testTimeout: 120_000, hookTimeout: 120_000 } : { testTimeout: 30_000, hookTimeout: 30_000 };

export default defineConfig({
  test: {
    ...HANG_ONLY,
    coverage: { provider: 'v8', include: ['src/**/*.ts'], exclude: ['src/main.ts'], thresholds: { lines: 95, branches: 90, functions: 95, statements: 95 } },
  },
});
