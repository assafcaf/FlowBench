// The CLI tests spawn node, git and bash many times per test. Git Bash on Windows starts a process
// about ten times slower than Linux does, so the default 5 s per test is too short there.
import { defineProject } from 'vitest/config';

const slow = process.platform === 'win32';

export default defineProject({
  test: {
    testTimeout: slow ? 120_000 : 20_000,
    hookTimeout: slow ? 120_000 : 20_000,
  },
});
