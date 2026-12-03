// Engineering standard R9: coverage holds at 95% of lines and 90% of branches, or the run fails.
// The composition root that binds the real tools and stdio is `packages/mcp/src/draft-main.ts`
// (ADR-0030), proven by starting that process; everything here is counted.
import { defineConfig } from 'vitest/config';

const slow = process.platform === 'win32';

export default defineConfig({
  test: {
    testTimeout: slow ? 120_000 : 30_000,
    coverage: { provider: 'v8', include: ['src/**/*.ts'], thresholds: { lines: 95, branches: 90, functions: 95, statements: 95 } },
  },
});
