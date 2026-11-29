// Root vitest config: one project per workspace (packages/*, apps/*). A workspace without its
// own vitest config runs with defaults. Per-package runs (`npm test -w <pkg>`) use the package's
// own `vitest run` and ignore this file.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: ['packages/*', 'apps/*'],
  },
});
