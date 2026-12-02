import { defineConfig } from 'vitest/config';

// The service test suite: `npm run test:services`. Seeds and profiles: FB_SEEDS, FB_SEED, FB_PROFILE (see README.md).
export default defineConfig({
  test: {
    include: ['**/*.test.ts'],
    setupFiles: ['./setup.ts'],
    testTimeout: 120_000,
    hookTimeout: 60_000,
    pool: 'forks',
  },
});
