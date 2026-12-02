/** Runs around every test: no engine error may go unnoticed (engineering standard R6). */
import { afterEach, expect } from 'vitest';
import { engineErrors } from './sut.js';

// Every git the code under test starts sees no machine-wide or user git config, so a test passes or
// fails the same on a laptop and on CI: what a repository knows (its identity too) is its own (T9).
process.env['GIT_CONFIG_NOSYSTEM'] = '1';
process.env['GIT_CONFIG_GLOBAL'] = '/dev/null';
process.env['GIT_TERMINAL_PROMPT'] = '0';

afterEach(() => {
  const left = engineErrors.splice(0);
  expect(left.map((x) => `${x.runId}: ${x.error instanceof Error ? x.error.message : String(x.error)}`), 'errors the engine reported and no test checked').toEqual([]);
});
