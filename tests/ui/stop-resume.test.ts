/**
 * Live work, Stop and Resume (S05, S20, S35): while an agent works, its context and tokens show
 * live; Stop cancels its turn over ACP and the run says stopped, not running; Resume redoes the
 * interrupted step and the run finishes, with nothing reading as still running.
 */
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { skipReason, STACK, unexpected, useSuite, WORKFLOWS } from './support/suite.js';

const skip = skipReason({ real: false });
const s = useSuite('stop-resume', {
  repos: { notes: { 'README.md': '# Notes\n' } },
  mock: {
    rules: [
      // the first session hangs mid-turn after reporting its context; a later one (the resume) finishes
      { match: 'Write a two-sentence note', times: 1, turns: [{ context: { used: 4321, size: 200000 }, hang: true }] },
      { match: 'Write a two-sentence note', turns: [{ write: 'outputs', text: 'One. Two.\n', usage: { inputTokens: 700, outputTokens: 70 } }] },
    ],
  },
});

describe.skipIf(skip !== undefined)(`stop and resume on ${STACK}`, () => {
  it('live context while working → Stop → stopped → Resume → done', async () => {
    const ui = await s.person();
    const project = await ui.importWorkflow(join(WORKFLOWS, 'mini.json'));
    await ui.openWorkflow(project, 'main');
    const run = await ui.startRun({ repo: s.repos['notes'] ?? '', inputs: ['A note'] });

    await run.waitForStep('main.write', 'running');
    // S20: the working agent shows its context live, before its turn ends
    await expect.poll(async () => (await run.workers('main.write')).map((w) => w.line).join(' '), { timeout: 30_000 }).toMatch(/4\.3k of 200k in context/);
    await ui.shot('working');

    await run.action('Stop');
    await expect.poll(() => s.mock.records().filter((r) => r.kind === 'cancelled').length, { timeout: 30_000 }).toBe(1);
    await run.waitForStatus(/stopped/i);
    expect((await run.steps()).filter((st) => st.state === 'running')).toEqual([]);
    await ui.shot('stopped');

    await run.action('Resume');
    await run.waitForStep('main.ok', 'needs-you');
    await run.decide('main.ok', 'Approve');
    await run.waitForStatus(/done/i);
    expect(unexpected(ui.errors)).toEqual([]);
  });
});
