// Engineering standard R9: coverage holds at 95% of lines and 90% of branches, or the run fails.
// `editor-main.ts`, `gateway-main.ts`, `keys-main.ts`, `web-main.ts` and `docker-images-main.ts` are composition roots: proven by starting the real
// processes in containers (tests/docker, the compose smoke test), which coverage cannot see. `main.ts`,
// the composition root of `npm run app`, is proven by starting the real process (test/main.test.ts).
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: { provider: 'v8', include: ['src/**/*.ts'], exclude: ['src/editor-main.ts', 'src/gateway-main.ts', 'src/keys-main.ts', 'src/web-main.ts', 'src/main.ts'], thresholds: { lines: 95, branches: 90, functions: 95, statements: 95 } },
  },
});
