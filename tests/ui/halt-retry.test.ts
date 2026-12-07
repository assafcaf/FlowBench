/**
 * QA P15-3: Retry on a halt clears its card as soon as the run says it resumed (its own log event,
 * heard live), with no reload: the card neither stays up nor keeps its buttons greyed out. On each
 * way a tab reaches the live stream: the browser's SharedWorker, and the leader tab without one.
 * The tab holds at most one request open the whole time (its live stream, on the leader way): a
 * browser allows six per host, and nothing a tab gave up on may keep one.
 */
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { skipReason, unexpected, useSuite, WORKFLOWS } from './support/suite.js';

const skip = skipReason({ real: false });
const s = useSuite('halt-retry', {
  repos: { notes: { 'README.md': '# Notes\n' } },
  // each run's first writer turn fails (the run halts, offering Retry); the retried turn works, slowly (the tests run in order)
  mock: {
    rules: [
      { match: 'Write a two-sentence note', times: 1, turns: [{ error: 'The model is unavailable.' }] },
      { match: 'Write a two-sentence note', times: 1, turns: [{ delayMs: 3000, say: 'Wrote the note.', write: 'outputs' }] },
      { match: 'Write a two-sentence note', times: 1, turns: [{ error: 'The model is unavailable.' }] },
    ],
    default: [{ delayMs: 3000, say: 'Wrote the note.', write: 'outputs' }],
  },
});

const WAYS = [
  { way: 'the shared worker', script: undefined },
  { way: 'the leader tab (no SharedWorker)', script: "Object.defineProperty(globalThis, 'SharedWorker', { value: undefined, configurable: true, writable: true });" },
];

describe.skipIf(skip !== undefined)('Retry on a halt', () => {
  for (const w of WAYS) {
    it(`clears the halt card without a reload, through ${w.way}`, async () => {
      const ui = await s.person(undefined, w.script);
      // the requests this tab has open now; those open past a second are held
      const open = new Map<object, { what: string; at: number }>();
      ui.page.on('request', (r) => open.set(r, { what: `${r.method()} ${r.url().replace(/^https?:\/\/[^/]+/, '')}`, at: Date.now() }));
      for (const e of ['requestfinished', 'requestfailed'] as const) ui.page.on(e, (r) => open.delete(r));
      const held = (): string[] => [...open.values()].filter((o) => Date.now() - o.at > 1_000).map((o) => o.what);
      // only the live stream may stay open, and only on the leader way (the worker holds the shared one)
      const holdsOnlyItsStream = (): void => {
        for (const h of held()) expect(h).toBe('GET /__flowbench/gateway/v1/live');
        expect(held().length).toBeLessThanOrEqual(w.script === undefined ? 0 : 1);
      };
      const project = await ui.importWorkflow(join(WORKFLOWS, 'mini.json'));
      await ui.openWorkflow(project, 'main');
      const run = await ui.startRun({ repo: s.repos['notes'] ?? '', inputs: ['A note about retries'] });
      const card = await run.card('main.write');
      const id = await card.getAttribute('id');
      if (id === null) throw new Error('the halt card has no id');
      const loads = ui.requests.filter((r) => r.startsWith('GET /') && !r.includes('/__flowbench/')).length;
      await card.locator('.x-ans').filter({ hasText: 'Retry' }).first().click();
      // the card leaves (or folds to who answered) while the retried turn still works: nothing greyed out stays
      const state = (): Promise<string> =>
        ui.page.evaluate((cid) => {
          const el = document.getElementById(cid);
          if (el === null) return 'gone';
          if (el.querySelector('.x-ans, textarea') === null) return 'answered';
          return el.querySelector('button[disabled]') !== null ? 'greyed' : 'open';
        }, id);
      await expect.poll(state, { timeout: 2_500, interval: 100 }).toMatch(/^(gone|answered)$/);
      holdsOnlyItsStream();
      await run.waitForStep('main.write', 'done');
      await run.waitForStep('main.ok', 'needs-you');
      expect(await state()).toMatch(/^(gone|answered)$/);
      // nothing was loaded again: the page heard it live
      expect(ui.requests.filter((r) => r.startsWith('GET /') && !r.includes('/__flowbench/')).length).toBe(loads);
      holdsOnlyItsStream();
      expect(unexpected(ui.errors)).toEqual([]);
    });
  }
});
