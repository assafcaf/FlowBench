/**
 * The smallest real run, as a person does it: import a workflow, Run it on a repository, see the
 * agent's work and its tokens, approve at the gate, and find the result committed on the run's
 * branch. Runs on the mock agent and on a real one (it asserts nothing a model decides).
 */
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AGENT, skipReason, STACK, useSuite, WORKFLOWS, unexpected } from './support/suite.js';

const skip = skipReason({ real: true });
const s = useSuite('mini', {
  repos: { notes: { 'README.md': '# Notes\n' } },
  mock: { default: [{ say: 'Wrote the note.', write: 'outputs', usage: { inputTokens: 1200, outputTokens: 300 } }] },
});

describe.skipIf(skip !== undefined)(`mini on ${STACK} with the ${AGENT} agent`, () => {
  it('runs write → gate → done through the UI, with tokens and a committed note', async () => {
    const ui = await s.person();
    const project = await ui.importWorkflow(join(WORKFLOWS, 'mini.json'));
    await ui.openWorkflow(project, 'main');
    const run = await ui.startRun({ repo: s.repos['notes'] ?? '', inputs: ['A note about end-to-end tests'] });

    await run.waitForStep('main.write', 'done');
    await run.waitForStep('main.ok', 'needs-you');
    expect(await run.status()).toMatch(/needs you/i);
    if (AGENT === 'mock') expect(await run.meta()).toMatch(/1\.2k tokens in · 300 out/);
    await ui.shot('gate');

    await run.decide('main.ok', 'Approve');
    await run.waitForStatus(/done/i);
    await run.waitForStep('main.done', 'done');
    await ui.shot('done');

    expect(await run.made('main.write')).toEqual(['note.md']);
    if (AGENT === 'mock') expect(s.mock.records().filter((r) => r.kind === 'wrote').flatMap((r) => r.files ?? [])).toEqual([expect.stringMatching(/note\.md$/)]);
    expect(unexpected(ui.errors)).toEqual([]);
  });
});
