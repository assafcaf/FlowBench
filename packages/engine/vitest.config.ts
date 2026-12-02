// The engine tests wait on timers between moves; Windows timers tick about every 15 ms, so a test
// that settles a run many times takes several times longer there than the default 5 s allows.
import { defineProject } from 'vitest/config';

const slow = process.platform === 'win32';

export default defineProject({
  test: {
    testTimeout: slow ? 60_000 : 20_000,
  },
});
