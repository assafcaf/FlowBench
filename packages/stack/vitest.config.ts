// Engineering standard R9: coverage holds at 95% of lines and 90% of branches, or the run fails.
// `editor-main.ts`, `gateway-main.ts`, `keys-main.ts`, `web-dev-main.ts` and `docker-images-main.ts` are composition roots: proven by starting the real
// processes in containers (tests/docker, the compose smoke test), which coverage cannot see; `docker-images-main.ts`
// by running it against a real Docker (tests/docker/images.ts). `main.ts`,
// the composition root of `npm run app`, is proven by starting the real process (test/main.test.ts).
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: { provider: 'v8', include: ['src/**/*.ts'], exclude: ['src/editor-main.ts', 'src/gateway-main.ts', 'src/keys-main.ts', 'src/web-dev-main.ts', 'src/main.ts', 'src/docker-images-main.ts'], thresholds: { lines: 95, branches: 90, functions: 95, statements: 95 } },
  },
});
