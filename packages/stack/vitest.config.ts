// Engineering standard R9: coverage holds at 95% of lines and 90% of branches, or the run fails.
// `main.ts` is the composition root of `npm run app`: it is proven by starting the real process
// (test/main.test.ts), which coverage cannot see inside, so it is left out of the count.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: { provider: 'v8', include: ['src/**/*.ts'], exclude: ['src/main.ts'], thresholds: { lines: 95, branches: 90, functions: 95, statements: 95 } },
  },
});
