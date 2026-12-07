/**
 * Parallel copies of a nested workflow (copies.json): a lister writes three topics, a dispatch runs
 * one copy of "One note" per topic, two at a time; inside each copy a check loops the writer back
 * once; then a gate. Checks the fan-out limit by agent turns (never by step rows), that every copy
 * is told apart by its item, and per-agent tokens.
 */
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { maxConcurrentTurns } from './support/facts.js';
import { skipReason, useSuite, WORKFLOWS, unexpected } from './support/suite.js';

const skip = skipReason({ real: false });
const s = useSuite('copies', {
  repos: { notes: { 'README.md': '# Notes\n' } },
  mock: {
    rules: [
      { match: 'List exactly three', turns: [{ write: 'outputs', text: '- alpha\n- beta\n- gamma\n', usage: { inputTokens: 300, outputTokens: 30 } }] },
      // a try after a failed check: its brief says the check sent it back, naming the report by path (engine/1.11)
      { match: 'sent this step back', turns: [{ delayMs: 600, write: 'outputs', text: 'One. Two. Three.\n', usage: { inputTokens: 400, outputTokens: 60 } }] },
      { match: 'Write a short note', turns: [{ delayMs: 600, write: 'outputs', text: 'Too short\n', usage: { inputTokens: 400, outputTokens: 50 } }, { delayMs: 600, write: 'outputs', text: 'One. Two. Three.\n', usage: { inputTokens: 400, outputTokens: 60 } }] },
    ],
  },
});

describe.skipIf(skip !== undefined)('parallel copies with a check loop', () => {
  it('three copies, two at a time, each loops once, gate, done', async () => {
    const ui = await s.person();
    const project = await ui.importWorkflow(join(WORKFLOWS, 'copies.json'));
    await ui.openWorkflow(project, 'main');
    const run = await ui.startRun({ repo: s.repos['notes'] ?? '', inputs: ['Notes about Greek letters'] });

    await run.waitForStep('main.ok', 'needs-you');
    await ui.shot('gate');
    const writes = s.mock.prompts().filter((p) => /Write a short note/.test(p.prompt));
    // 3 copies × (a failing try + a passing one)
    expect(writes.length).toBe(6);
    expect(maxConcurrentTurns(s.mock.records(), /Write a short note/)).toBeLessThanOrEqual(2);
    // each copy is told apart by its item somewhere on the page (S24)
    const copies = await run.copies('main.each');
    expect(copies.map((c) => c.state)).toEqual(['done', 'done', 'done']);
    for (const item of ['alpha', 'beta', 'gamma']) expect(copies.some((c) => c.label.includes(item))).toBe(true);
    // the copies on one clock: a lane each, the one open followed, and how many worked at once
    const lanes = await run.lanes('main.each');
    expect(lanes.lanes.map((l) => l.state)).toEqual(['done', 'done', 'done']);
    expect(lanes.lanes.filter((l) => l.on)).toHaveLength(1);
    expect(lanes.head).toBe('3 copies · 2 at once');
    await ui.shot('copies-lanes');
    // per-agent tokens: the lister's own figures (300 in, 30 out)
    const workers = await run.workers('main.list');
    expect(workers.map((w) => w.name)).toEqual(['lister']);
    expect(workers[0]?.line).toMatch(/300 tokens in · 30 out/);

    await run.decide('main.ok', 'Approve');
    await run.waitForStatus(/done/i);
    expect(unexpected(ui.errors)).toEqual([]);
  });
});
