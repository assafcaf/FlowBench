// UI end-to-end runs: `npm run ui` = vitest run --root tests/ui. Each file starts its own app
// (stack), browser and repositories, so files run in parallel; tests inside a file run in order.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'ui',
    include: ['**/*.test.ts'],
    testTimeout: 300_000,
    hookTimeout: 200_000,
    fileParallelism: true,
    maxWorkers: Number(process.env['FB_UI_WORKERS'] ?? 4),
  },
});
