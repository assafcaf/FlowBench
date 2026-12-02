// Engineering standard R9: coverage holds at 95% of lines and 90% of branches, or the run fails.
// `main.ts` and `cli.ts` are composition roots: proven by starting the real process, which coverage
// cannot see inside, so they are left out of the count and kept to wiring only.
import { defineConfig } from 'vitest/config';

const slow = process.platform === 'win32';

export default defineConfig({
  test: {
    testTimeout: slow ? 120_000 : 30_000,
    coverage: { provider: 'v8', include: ['src/**/*.ts'], exclude: ['src/main.ts', 'src/cli.ts'], thresholds: { lines: 95, branches: 90, functions: 95, statements: 95 } },
  },
});
