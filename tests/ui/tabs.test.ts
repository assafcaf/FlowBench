/**
 * ADR-0050: the browser holds one live stream, shared by its tabs and split by topic. Twenty tabs
 * of one browser profile, each on a different run that needs the person, all follow their runs
 * live, and a Retry pressed in one of them is still answered within its budget: before, each tab
 * held a stream per run plus one for launch progress, so three tabs used up the six connections a
 * browser allows per host and every other request waited (runs bug (c)).
 */
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { App, RunPage } from './support/app.js';
import { RunPage as Run } from './support/app.js';
import { skipReason, unexpected, useSuite, WORKFLOWS } from './support/suite.js';

/** Tabs open at once, each on its own run. */
const TABS = 20;
/** How long a Retry may take to be answered with every tab open (an answer from the engine on this machine takes well under a second). */
const RETRY_BUDGET_MS = 5_000;

const skip = skipReason({ real: false });
const s = useSuite('tabs', {
  repos: { notes: { 'README.md': '# Notes\n' } },
  // every writer's turn fails, so each run halts on its first step and offers Retry
  mock: { rules: [{ match: 'Write a two-sentence note', turns: [{ error: 'The model is unavailable.' }] }] },
});

describe.skipIf(skip !== undefined)('one live stream for every tab (ADR-0050)', () => {
  it(`${String(TABS)} tabs on ${String(TABS)} runs: every tab follows its run live, and Retry answers within budget`, async () => {
    const ui = await s.person();
    const streams: string[] = [];
    ui.onRequest((url, method) => {
      if (method === 'GET' && (/\/v1\/live$/.test(url) || /\/stream(\?|$)/.test(url))) streams.push(url.replace(/^https?:\/\/[^/]+/, ''));
    });
    const project = await ui.importWorkflow(join(WORKFLOWS, 'mini.json'));
    const runs: string[] = [];
    for (let i = 0; i < TABS; i++) {
      await ui.openWorkflow(project, 'main');
      const run = await ui.startRun({ repo: s.repos['notes'] ?? '', inputs: [`Note ${String(i + 1)}`] });
      runs.push(run.id);
    }
    const tabs: Array<{ app: App; run: RunPage }> = [];
    for (const id of runs) {
      const app = await ui.tab();
      const run = new Run(app, project, id, s.repos['notes'] ?? '');
      await run.open();
      tabs.push({ app, run });
    }
    // every tab shows its own run halted, read live
    for (const t of tabs) await t.run.waitForStep('main.write', 'needs-you');
    await ui.shot('twenty-tabs');

    const last = tabs[tabs.length - 1];
    if (last === undefined) throw new Error('no tab');
    const card = await last.run.card('main.write');
    const halt = await card.getAttribute('id');
    const asked = Date.now();
    const answered = last.app.page.waitForResponse((r) => r.request().method() === 'POST' && /\/v1\/runs\/[^/]+\/commands$/.test(r.url()), { timeout: RETRY_BUDGET_MS });
    await card.locator('.x-ans').filter({ hasText: 'Retry' }).first().click();
    expect((await answered).status()).toBe(200);
    expect(Date.now() - asked).toBeLessThan(RETRY_BUDGET_MS);
    // the retried turn fails again, and that tab hears it live: a new halt, with nothing reloaded
    await expect.poll(() => s.mock.records().filter((r) => r.kind === 'prompt').length, { timeout: 30_000 }).toBeGreaterThan(TABS);
    await expect.poll(async () => (await last.run.card('main.write')).getAttribute('id'), { timeout: 30_000 }).not.toBe(halt);

    // one stream for the whole browser: no tab opened one of its own
    // no tab opened a stream of its own: every tab heard its run through the browser's one stream (its SharedWorker)
    expect(streams).toEqual([]);
    for (const t of tabs) expect(unexpected(t.app.errors)).toEqual([]);
    expect(unexpected(ui.errors)).toEqual([]);
    shared.project = project;
    shared.runs = runs;
  });

  it('without a SharedWorker the tabs elect one leader that holds the stream; when it closes, another takes over', async () => {
    const { project, runs } = shared;
    if (runs.length < 3) throw new Error('the first scenario started no runs');
    const ui = await s.person(undefined, "Object.defineProperty(globalThis, 'SharedWorker', { value: undefined, configurable: true, writable: true });");
    const tabs: Array<{ app: App; run: RunPage; streams: number }> = [];
    for (const [i, id] of runs.slice(0, 3).entries()) {
      // the person's first tab is one of the three
      const app = i === 0 ? ui : await ui.tab();
      const t = {
        app,
        run: new Run(app, project, id, s.repos['notes'] ?? ''),
        get streams(): number {
          return app.requests.filter((r) => /^GET .*\/v1\/live$/.test(r)).length;
        },
      };
      await t.run.open();
      tabs.push(t);
    }
    for (const t of tabs) await t.run.waitForStep('main.write', 'needs-you');
    // one tab holds the stream for all three
    expect(tabs.map((t) => t.streams).reduce((a, b) => a + b, 0)).toBe(1);
    const leader = tabs.find((t) => t.streams === 1);
    if (leader === undefined) throw new Error('no tab holds the stream');
    await leader.app.page.close();
    const rest = tabs.filter((t) => t !== leader);
    // another tab takes the lock and opens the stream; the others ask it for their runs again
    await expect.poll(() => rest.reduce((a, t) => a + t.streams, 0), { timeout: 30_000 }).toBe(1);
    const other = rest[0];
    if (other === undefined) throw new Error('no tab left');
    const card = await other.run.card('main.write');
    const halt = await card.getAttribute('id');
    await card.locator('.x-ans').filter({ hasText: 'Retry' }).first().click();
    await expect.poll(async () => (await other.run.card('main.write')).getAttribute('id'), { timeout: 30_000 }).not.toBe(halt);
    for (const t of rest) expect(unexpected(t.app.errors)).toEqual([]);
  });
});

/** What the first scenario leaves for the second: its project and runs. */
const shared: { project: string; runs: string[] } = { project: '', runs: [] };
