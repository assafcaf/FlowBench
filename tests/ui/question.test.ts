/**
 * An agent asks the person a question mid-step (ask.json: its step may ask the person, so its brief
 * names a question file): the card shows the question, the answer typed on the run page reaches the
 * same agent session, and it finishes its work (S25 for the card, S07's cap aside).
 */
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { skipReason, STACK, UI_WORKFLOWS, useSuite, unexpected } from './support/suite.js';

const QUESTION = 'Should the note be formal or casual?';
const ANSWER = 'Casual, please: two short sentences.';
const skip = skipReason({ real: false });
const s = useSuite('question', {
  repos: { notes: { 'README.md': '# Notes\n' } },
  mock: { default: [{ ask: QUESTION, usage: { inputTokens: 100, outputTokens: 20 } }, { write: 'outputs', text: 'Hi. Bye.\n', usage: { inputTokens: 200, outputTokens: 40 } }] },
});

describe.skipIf(skip !== undefined)(`agent question on ${STACK}`, () => {
  it('the question shows as a card; the answer reaches the agent; the step finishes', async () => {
    const ui = await s.person();
    const project = await ui.importWorkflow(join(UI_WORKFLOWS, 'ask.json'));
    await ui.openWorkflow(project, 'main');
    const run = await ui.startRun({ repo: s.repos['notes'] ?? '', inputs: ['A note'] });

    const card = await run.card('main.write');
    expect(await card.innerText()).toContain(QUESTION);
    await ui.shot('question');
    await run.answer('main.write', ANSWER);

    await run.waitForStep('main.write', 'done');
    await run.waitForStep('main.ok', 'needs-you');
    const prompts = s.mock.prompts();
    // the answer goes to the agent that asked: the same session, its next prompt
    expect(prompts.length).toBe(2);
    expect(prompts[1]?.sessionId).toBe(prompts[0]?.sessionId);
    expect(prompts[1]?.prompt).toContain(ANSWER);
    expect(unexpected(ui.errors)).toEqual([]);
  });
});
