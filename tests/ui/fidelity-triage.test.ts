/**
 * Execution fidelity on an incident triage (workflows/fidelity-triage.json): two investigators work
 * side by side and both ask the person at once; then a nested workflow runs as copies, one per
 * suspect, two at a time, each with its own check loop; one copy's loop runs out of tries and halts
 * inside its copy while the others finish; Retry gives it one more try; a gate closes the incident.
 *
 * Failure classes from human-in-the-loop graph engines (LangGraph interrupts in parallel branches,
 * Temporal signals): an answer routed to the wrong waiting branch, a resumed branch that starts over
 * instead of going on, one branch's question blocking the other, a halt in a copy that stalls or
 * cancels its siblings, and a loop budget shared between copies.
 */
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { events, expectFaithful, expectNoSharedSegment, ofType } from './support/log.js';
import { skipReason, useSuite, UI_WORKFLOWS, unexpected } from './support/suite.js';

const WF = join(UI_WORKFLOWS, 'fidelity-triage.json');
const ANS_LOGS = 'Look at the checkout service only (answer for logs).';
const ANS_METRICS = 'Use the p99 latency panel (answer for metrics).';
const SUSPECTS = ['s1-pool', 's2-cache', 's3-dns'];
const skip = skipReason({ real: false });
const s = useSuite('fidelity-triage', {
  repos: { ops: { 'README.md': '# Ops\n' } },
  mock: {
    rules: [
      { match: 'TRIAGE-LOGS', turns: [{ delayMs: 200, ask: 'Which service should I read the logs of?' }, { write: 'outputs', text: 'errors in checkout\n' }] },
      { match: 'TRIAGE-METRICS', turns: [{ delayMs: 200, ask: 'Which latency panel matters?' }, { write: 'outputs', text: 'p99 is up\n' }] },
      { match: 'TRIAGE-LEAD', turns: [{ write: 'outputs', text: SUSPECTS.map((x) => `- ${x}`).join('\n') + '\n' }] },
      // s2's fix never says FIXED in its three tries (one try and two loops back); the try Retry gives does
      { match: 'TRIAGE-FIX[\\s\\S]*s2-cache', times: 3, turns: [{ delayMs: 150, write: 'outputs', text: 'tried again\n' }, { write: 'outputs', text: 'FIXED\n' }] },
      { match: 'TRIAGE-FIX', turns: [{ delayMs: 150, write: 'outputs', text: 'FIXED\n' }] },
    ],
  },
});

describe.skipIf(skip !== undefined)('incident triage: parallel questions, copies with loops', () => {
  it('both investigators ask at once and each answer reaches only its own session; a copy out of tries halts alone; Retry gives one more try', async () => {
    const ui = await s.person();
    const project = await ui.importWorkflow(WF);
    await ui.openWorkflow(project, 'main');
    const run = await ui.startRun({ repo: s.repos['ops'] ?? '', inputs: ['Checkout is slow since 10:00'] });

    // both questions are open together before either is answered
    await run.waitForStep('main.logs', 'needs-you');
    await run.waitForStep('main.metrics', 'needs-you');
    const asked = ofType(await events(ui, run.id), 'AskedPerson').filter((e) => e['kind'] === 'question');
    expect(asked.map((e) => e['inst']).sort()).toEqual(['main:logs', 'main:metrics']);
    // answered in the opposite order to the asking
    await run.answer('main.metrics', ANS_METRICS);
    await run.answer('main.logs', ANS_LOGS);

    // s2's copy runs out of tries and halts inside its copy; the other copies finish
    await run.waitForStep('main.fixes', 'needs-you');
    const halted = ofType(await events(ui, run.id), 'Halted');
    expect(halted).toHaveLength(1);
    const haltedInst = String(halted[0]?.['inst']);
    expect(haltedInst).toMatch(/^main\/fixes#2:verify$/);
    await run.decide('main.fixes', 'Retry');
    await run.decide('main.close', 'Approve');
    await run.waitForStatus(/done/i);

    const evs = await events(ui, run.id);
    expectFaithful(evs, WF);
    // ADR-0049: no folder an agent was shown names the run or a runs folder (single steps, worktree items, nested copies)
    expectNoSharedSegment(s.mock.shownFolders(), run.id);
    expect(ofType(evs, 'RunEnded')[0]?.['result']).toBe('success');

    // each answer reached its own session only, as that session's next prompt
    const prompts = s.mock.prompts();
    const sessionOf = (tag: string) => prompts.find((p) => p.n === 1 && p.prompt.includes(tag))?.sessionId;
    const after = (sid: string | undefined) => prompts.filter((p) => p.sessionId === sid && p.n > 1).map((p) => p.prompt);
    const logsNext = after(sessionOf('TRIAGE-LOGS'));
    const metricsNext = after(sessionOf('TRIAGE-METRICS'));
    expect(logsNext).toHaveLength(1);
    expect(metricsNext).toHaveLength(1);
    expect(logsNext[0]).toContain(ANS_LOGS);
    expect(logsNext[0]).not.toContain(ANS_METRICS);
    expect(metricsNext[0]).toContain(ANS_METRICS);
    expect(metricsNext[0]).not.toContain(ANS_LOGS);

    // the lead started only after both views were in
    const leadReady = evs.find((e) => e.type === 'InstanceReady' && e['inst'] === 'main:lead')?.seq ?? 0;
    for (const inst of ['main:logs', 'main:metrics']) expect(leadReady).toBeGreaterThan(evs.find((e) => e.type === 'InstanceDone' && e['inst'] === inst)?.seq ?? Number.POSITIVE_INFINITY);

    // each copy fixed its own suspect: the brief names it and no other
    const fixes = prompts.filter((p) => p.n === 1 && p.prompt.includes('TRIAGE-FIX'));
    for (const x of SUSPECTS) expect(fixes.some((p) => p.prompt.includes(x)), x).toBe(true);
    for (const p of fixes) expect(SUSPECTS.filter((x) => p.prompt.includes(x))).toHaveLength(1);

    // loops are per copy: copy 2 went back twice (its max), then once more after Retry; the others never
    const loops = ofType(evs, 'LoopWentBack');
    const byCopy = (n: number) => loops.filter((l) => String(l['from']).startsWith(`main/fixes#${String(n)}:`)).length;
    expect(byCopy(1)).toBe(0);
    expect(byCopy(3)).toBe(0);
    expect(byCopy(2)).toBe(3);
    // each try a loop sent back names the report of the try that failed, by its path, and the fix note by the try that wrote it (engine/1.11, QA P9)
    const s2 = fixes.filter((p) => p.prompt.includes('s2-cache'));
    expect(s2).toHaveLength(4);
    expect(s2[0]?.prompt).not.toContain('sent this step back');
    for (const [i, p] of s2.slice(1, 3).entries()) {
      expect(p.prompt).toMatch(new RegExp(`This is try ${String(i + 2)}: Fixed\\? sent this step back\\.\\nSent back with:\\n- fail \\(report: why a check failed\\): \`\\.work/runs/${run.id}/copies/2/reports/verify-${String(i + 1)}\\.md\`, from its try ${String(i + 1)}`));
      // every try writes the same words, so the note as it stands is the one try 1 wrote
      expect(p.prompt).toContain(`- fix (fix: the fix of one suspect): \`.work/runs/${run.id}/copies/2/fix.md\`, written by your try 1`);
      expect(p.prompt).not.toContain('not-fixed');
    }
    // nothing else halted, nothing was cancelled, and the halt never stopped copies 1 and 3
    expect(ofType(evs, 'Cancelled')).toEqual([]);
    for (const n of [1, 3]) expect(ofType(evs, 'ScopeEnded').some((e) => e['scope'] === `main/fixes#${String(n)}` && e['result'] === 'success')).toBe(true);
    expect(unexpected(ui.errors)).toEqual([]);
  });
});
