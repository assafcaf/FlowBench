/** Runs around every test: no engine error may go unnoticed (engineering standard R6). */
import { afterEach, expect } from 'vitest';
import { engineErrors } from './sut.js';

afterEach(() => {
  const left = engineErrors.splice(0);
  expect(left.map((x) => `${x.runId}: ${x.error instanceof Error ? x.error.message : String(x.error)}`), 'errors the engine reported and no test checked').toEqual([]);
});
