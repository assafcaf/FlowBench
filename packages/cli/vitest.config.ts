// The CLI tests spawn node, git and bash many times per test. Git Bash on Windows starts a process
// about ten times slower than Linux does, so the default 5 s per test is too short there.
import { defineProject } from 'vitest/config';

// R8: the repo's one hang-only test limit, the same line in every package (assumption C6; `npm run check:standard` holds the standard packages to it).
const HANG_ONLY = process.platform === 'win32' ? { testTimeout: 120_000, hookTimeout: 120_000 } : { testTimeout: 30_000, hookTimeout: 30_000 };

export default defineProject({
  test: {
    ...HANG_ONLY,
  },
});
