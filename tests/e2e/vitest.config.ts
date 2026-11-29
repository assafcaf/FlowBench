// e2e (docs/04-architecture §9): `npm run e2e` = vitest run --root tests/e2e. The global setup
// builds the kit, the CLI and the web app from the current sources, so the tests run what ships.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'e2e',
    include: ['*.test.ts'],
    globalSetup: ['./setup.ts'],
    testTimeout: 120_000,
    hookTimeout: 180_000,
    fileParallelism: false,
  },
});
