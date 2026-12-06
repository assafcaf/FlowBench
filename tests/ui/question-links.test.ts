/**
 * Two agents of one run each ask the person a question at once (ask-two.json). A link to one
 * request (`…/runs/<rid>/item/<id>`, as the Inbox and notifications give it) opens that request by
 * its own id: its step, its agent, its card. Never the step the page had selected, and never the
 * first request it holds (QA P9-2: the metrics step's link opened the logs step's question).
 */
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { skipReason, UI_WORKFLOWS, useSuite, unexpected } from './support/suite.js';

const LOGS = 'Which service do the logs come from?';
const METRICS = 'Which dashboard holds the metrics?';
const skip = skipReason({ real: false });
const s = useSuite('question-links', {
  repos: { notes: { 'README.md': '# Notes\n' } },
  mock: {
    rules: [
      { match: 'Summarise the logs', turns: [{ ask: LOGS }] },
      { match: 'Summarise the metrics', turns: [{ ask: METRICS }] },
    ],
  },
});

describe.skipIf(skip !== undefined)('a link to one of two open questions', () => {
  it('each link opens its own question, from another one already open and on a fresh load', async () => {
    const ui = await s.person();
    const project = await ui.importWorkflow(join(UI_WORKFLOWS, 'ask-two.json'));
    await ui.openWorkflow(project, 'main');
    const run = await ui.startRun({ repo: s.repos['notes'] ?? '', inputs: ['Last night'] });
    // the two questions, by their own ids
    const logs = await (await run.card('main.logs')).getAttribute('id');
    const metrics = await (await run.card('main.metrics')).getAttribute('id');
    if (logs === null || metrics === null || logs === metrics) throw new Error(`two questions with their own ids, not ${String(logs)} and ${String(metrics)}`);
    const link = (dom: string) => `#/p/${project}/runs/${run.id}/item/${dom.replace(/^need-/, '')}`;
    const shown = ui.page.locator('.fb-rws [id^="need-"]:not(.is-answered)');
    const opens = async (dom: string, words: string) => {
      await expect.poll(async () => shown.first().getAttribute('id'), { timeout: 10_000 }).toBe(dom);
      expect(await shown.first().innerText()).toContain(words);
    };
    // on the open page: one link after the other, each from the other's selection
    const order: Array<[string, string]> = [[metrics, METRICS], [logs, LOGS], [metrics, METRICS]];
    for (const [dom, words] of order) {
      await ui.page.evaluate((h: string) => {
        location.hash = h;
      }, link(dom));
      await opens(dom, words);
    }
    // a fresh load of each link
    const fresh: Array<[string, string]> = [[metrics, METRICS], [logs, LOGS]];
    for (const [dom, words] of fresh) {
      await ui.page.goto(`${ui.base}${link(dom)}`);
      await opens(dom, words);
    }
    expect(unexpected(ui.errors)).toEqual([]);
  });
});
