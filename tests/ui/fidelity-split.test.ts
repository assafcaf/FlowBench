/**
 * Execution fidelity on a ticket split into tasks (workflows/fidelity-split.json): one agent step
 * run per item, seven items, three at a time, each in its own worktree; one item ends its turn
 * without its output, halts, and is retried with a note while the others go on; then a script
 * tallies every item's result.
 *
 * Failure classes taken from fan-out engines (GitHub Actions matrix, LangGraph Send, Temporal child
 * workflows): the parallel limit overshot, an item run twice or never, an item reading another's
 * line, one failure cancelling its siblings when the definition never said so, a retry that starts
 * a fresh session instead of going on, and a join that runs before every item is in.
 */
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { events, expectFaithful, expectNoSharedSegment, maxTurnsAtOnce, ofType, runFile } from './support/log.js';
import { skipReason, useSuite, UI_WORKFLOWS, unexpected } from './support/suite.js';

const WF = join(UI_WORKFLOWS, 'fidelity-split.json');
const TASKS = ['t1 rename the flag', 't2 add a test', 't3 fix the typo', 't4 update the docs', 't5 bump the version', 't6 tidy imports', 't7 log the change'];
const RETRY_NOTE = 'The docs live in docs/flags.md (retry note).';
const skip = skipReason({ real: false });
const s = useSuite('fidelity-split', {
  repos: { flags: { 'README.md': '# Flags\n', 'docs/flags.md': '# Flags\n' } },
  mock: {
    rules: [
      { match: 'SPLIT-TICKET', turns: [{ write: 'outputs', text: TASKS.map((t) => `- ${t}`).join('\n') + '\n' }] },
      // t4's first turn ends without its output; Continue with a note goes on in the same session (ADR-0051)
      { match: 'DO-TASK[\\s\\S]*t4 update the docs', turns: [{ delayMs: 200, say: 'I could not find the docs.', write: false }, { write: 'outputs', text: 'docs updated\n' }] },
      { match: 'DO-TASK', turns: [{ delayMs: 300, write: 'outputs', text: 'task done\n' }] },
    ],
  },
});

describe.skipIf(skip !== undefined)('ticket split: one agent step per item', () => {
  it('seven items, three at a time, each once with its own line; one halts and is retried in its own session; the tally waits for all', async () => {
    const ui = await s.person();
    const project = await ui.importWorkflow(WF);
    await ui.openWorkflow(project, 'main');
    const run = await ui.startRun({ repo: s.repos['flags'] ?? '', inputs: ['Rename the beta flag everywhere'] });

    // the item that wrote nothing halts; its card names the missing file; the others finish
    const card = await run.card('main.do');
    expect(await card.innerText()).toMatch(/result-4\.md|did not write|wrote no|missing/i);
    await run.decide('main.do', 'Continue', RETRY_NOTE);
    await run.waitForStatus(/done/i);

    const evs = await events(ui, run.id);
    expectFaithful(evs, WF);
    // ADR-0049: no folder an agent was shown names the run or a runs folder (single steps, worktree items, nested copies)
    expectNoSharedSegment(s.mock.shownFolders(), run.id);
    expect(ofType(evs, 'RunEnded')[0]?.['result']).toBe('success');

    // every item done exactly once; only item 4 halted, once, and was retried once
    const doneItems = ofType(evs, 'InstanceDone').map((e) => String(e['inst'])).filter((i) => i.startsWith('main:do#'));
    expect(doneItems.sort()).toEqual(TASKS.map((_, i) => `main:do#${String(i + 1)}`).sort());
    expect(ofType(evs, 'Halted').map((h) => h['inst'])).toEqual(['main:do#4']);
    expect(ofType(evs, 'HaltResumed').map((h) => [h['inst'], h['action'], h['note']])).toEqual([['main:do#4', 'continue', RETRY_NOTE]]);
    // the siblings were not cancelled or skipped because one item halted
    expect(ofType(evs, 'Cancelled')).toEqual([]);
    expect(ofType(evs, 'StepSkipped').filter((e) => String(e['inst']).startsWith('main:do'))).toEqual([]);

    // what the agent was sent: one session per item, each naming its own line and no other
    const prompts = s.mock.prompts().filter((p) => p.prompt.includes('DO-TASK'));
    const firsts = prompts.filter((p) => p.n === 1);
    expect(firsts).toHaveLength(TASKS.length);
    for (const t of TASKS) {
      const mine = firsts.filter((p) => p.prompt.includes(t));
      expect(mine, t).toHaveLength(1);
      for (const other of TASKS.filter((x) => x !== t)) expect(mine[0]?.prompt, `${t} names ${other}`).not.toContain(other);
    }
    // the retry went on in item 4's own session, with the note
    const t4 = firsts.find((p) => p.prompt.includes('t4 update the docs'));
    const again = s.mock.prompts().filter((p) => p.sessionId === t4?.sessionId && p.n > 1);
    expect(again.map((p) => p.prompt)).toEqual([RETRY_NOTE]);

    // never more than three items at work at once, counted by agent turns in the log; and the limit was used
    expect(maxTurnsAtOnce(evs, /^main:do#/)).toBe(3);
    // each item worked in a worktree of its own
    const cwds = s.mock.records().filter((r) => r.kind === 'session').map((r) => r.cwd);
    const itemCwds = new Set(cwds.filter((c): c is string => typeof c === 'string' && c !== s.repos['flags']));
    expect(itemCwds.size).toBeGreaterThanOrEqual(TASKS.length);

    // the tally ran after every item, and saw all seven results
    const tallyReady = evs.find((e) => e.type === 'InstanceReady' && e['inst'] === 'main:tally')?.seq ?? 0;
    const lastItem = Math.max(...ofType(evs, 'InstanceDone').filter((e) => String(e['inst']).startsWith('main:do#')).map((e) => e.seq));
    expect(tallyReady).toBeGreaterThan(lastItem);
    expect(await runFile(ui, run.id, 'tally.md')).toBe('results: 7\n');
    expect(unexpected(ui.errors)).toEqual([]);
  });
});
