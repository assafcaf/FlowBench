// Engineering standard R9: coverage holds at 95% of lines and 90% of branches, or the run fails.
// cli.ts only wires the process to main(); everything it calls is covered through main.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: { provider: 'v8', include: ['src/**/*.ts'], exclude: ['src/cli.ts'], thresholds: { lines: 95, branches: 90, functions: 95, statements: 95 } },
  },
});
