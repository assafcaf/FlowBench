// These tests run git and bash many times; both start about ten times slower on Windows, so a
// test takes far longer there than the default 5 s allows.
import { defineProject } from 'vitest/config';

const slow = process.platform === 'win32';

export default defineProject({
  test: {
    testTimeout: slow ? 120_000 : 30_000,
  },
});
