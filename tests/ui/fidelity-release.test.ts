/**
 * Execution fidelity on a release-review workflow (workflows/fidelity-release.json): a planner,
 * then code and docs side by side, a check that loops the coder back with its report, a plain
 * script, an `after` edge, and a gate with three answers (ship, rework, drop) whose rework loop
 * jumps to the drop End when it runs out of tries. Every run is judged by the neutral oracle on its
 * own log, and the facts it must hold are read from the log and from what the agent was sent.
 *
 * The failure classes come from durable-execution and CI engines (Temporal, LangGraph, GitHub
 * Actions): a route taken that the definition never named, a loop counter that is not reset by an
 * outer loop, an order-only edge ignored, feedback lost on a loop, two runs started at once that
 * see each other's state.
 */
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { doneOrder, events, expectFaithful, expectNoSharedSegment, firstSeq, ofType } from './support/log.js';
import { skipReason, useSuite, UI_WORKFLOWS, unexpected } from './support/suite.js';

const WF = join(UI_WORKFLOWS, 'fidelity-release.json');
const NOTE_1 = 'Add a changelog line, and call it 2.1 (note one).';
const skip = skipReason({ real: false });
const s = useSuite('fidelity-release', {
  repos: { shop: { 'README.md': '# Shop\n' } },
  mock: {
    rules: [
      { match: 'RELEASE-PLAN', turns: [{ write: 'outputs', text: '- bump the version\n- note it\n' }] },
      // in the first test, each pass of the coder leaves the marker out once, so the check (one try)
      // sends it back once per pass: only a counter that starts again on the outer loop lets pass two through
      { match: 'RELEASE-CODE', times: 1, turns: [{ write: 'outputs', text: 'changed the version\n' }] },
      { match: 'RELEASE-CODE', times: 1, turns: [{ write: 'outputs', text: 'changed the version\nOK\n' }] },
      { match: 'RELEASE-CODE', times: 1, turns: [{ write: 'outputs', text: 'changed the version again\n' }] },
      { match: 'RELEASE-CODE', turns: [{ write: 'outputs', text: 'changed the version\nOK\n' }] },
      { match: 'RELEASE-DOCS', turns: [{ write: 'outputs', text: 'Version bumped.\n' }] },
      { match: 'RELEASE-NEWS', turns: [{ write: 'outputs', text: 'We released.\n' }] },
    ],
  },
});

describe.skipIf(skip !== undefined)('release review: routes, loops, order, as defined', () => {
  it('rework twice: the check loop and the gate loop each carry their feedback, the outer loop resets the inner, and the exhausted loop jumps to its End', async () => {
    const ui = await s.person();
    const project = await ui.importWorkflow(WF);
    await ui.openWorkflow(project, 'main');
    const run = await ui.startRun({ repo: s.repos['shop'] ?? '', inputs: ['Release 2.1 of the shop'] });

    await run.decide('main.review', 'Rework', NOTE_1);
    await run.waitForStep('main.review', 'needs-you');
    // no tries left: the rework goes nowhere back, so the card asks for no words
    await run.decide('main.review', 'Rework');
    await run.waitForStep('main.dropped', 'done');
    // the workflow ended at its cancelled End: the run says Cancelled, never Failed
    await run.waitForStatus(/^cancelled$/i);
    // the gate the person answered finished (its last answer jumped on): done, never skipped
    expect((await run.steps()).find((x) => x.key === 'main.review')?.state).toBe('done');
    await ui.shot('release-cancelled');

    const evs = await events(ui, run.id);
    expectFaithful(evs, WF);
    // ADR-0049: no folder an agent was shown names the run or a runs folder (single steps, worktree items, nested copies)
    expectNoSharedSegment(s.mock.shownFolders(), run.id);
    const ended = ofType(evs, 'RunEnded')[0];
    expect(ended?.['result']).toBe('cancelled');

    // the rework loop went back once with note one, then ran out and jumped to the drop End
    const loops = ofType(evs, 'LoopWentBack');
    const rework = loops.filter((l) => l['to'] === 'main:plan');
    expect(rework.map((l) => l['feedback'])).toEqual([NOTE_1]);
    const jumps = ofType(evs, 'Jumped');
    expect(jumps.map((j) => [j['from'], j['to']])).toEqual([['main:review', 'main:dropped']]);
    expect(doneOrder(evs)).not.toContain('main:done');

    // the check loop went back once per pass of the outer loop: its counter starts again
    const checkLoops = loops.filter((l) => l['to'] === 'main:code');
    expect(checkLoops.map((l) => l['count'])).toEqual([1, 1]);

    // what the agents were sent: the planner's second session has note one word for word; the
    // coder's second session names the check's report by its path for the try that failed, and its
    // own change by the try that wrote it, and never pastes the report (engine/1.11, QA P9)
    const prompts = s.mock.prompts();
    const plans = prompts.filter((p) => p.prompt.includes('RELEASE-PLAN'));
    expect(plans).toHaveLength(2);
    expect(plans[0]?.prompt).not.toContain(NOTE_1);
    expect(plans[1]?.prompt).toContain(NOTE_1);
    const codes = prompts.filter((p) => p.prompt.includes('RELEASE-CODE'));
    expect(codes.length).toBe(4);
    const told = (n: number, code: number) =>
      `This is try ${String(code)}: Change says OK? sent this step back.\nSent back with:\n- fail (report: why a check failed): \`.work/runs/${run.id}/reports/tests-${String(n)}.md\`, from its try ${String(n)}\n\nYour outputs so far:\n- change (change: what changed in the code): \`.work/runs/${run.id}/change.md\`, written by your try ${String(code - 1)}`;
    expect(codes[1]?.prompt).toContain(told(1, 2));
    expect(codes[3]?.prompt).toContain(told(3, 4));
    for (const c of codes) expect(c.prompt).not.toContain('missing-ok-marker');
    expect(checkLoops.map((l) => l['feedback'])).toEqual([undefined, undefined]);

    // order: code and docs were both asked for before either finished; news waited for pack (after)
    for (const pass of [0, 1]) {
      const codeAsk = evs.filter((e) => e.type === 'EffectRequested' && e['inst'] === 'main:code' && (e['input'] as { kind: string }).kind === 'turn')[pass === 0 ? 0 : 2];
      const docsAsk = evs.filter((e) => e.type === 'EffectRequested' && e['inst'] === 'main:docs' && (e['input'] as { kind: string }).kind === 'turn')[pass];
      expect(codeAsk, `pass ${String(pass + 1)}: code asked`).toBeDefined();
      expect(docsAsk, `pass ${String(pass + 1)}: docs asked`).toBeDefined();
    }
    const firstPackDone = firstSeq(evs, 'InstanceDone', 'main:pack');
    const firstNewsReady = firstSeq(evs, 'InstanceReady', 'main:news');
    expect(firstNewsReady).toBeGreaterThan(firstPackDone);
    const docsAsked = evs.find((e) => e.type === 'EffectRequested' && e['inst'] === 'main:docs')?.seq ?? Number.POSITIVE_INFINITY;
    expect(docsAsked).toBeLessThan(firstSeq(evs, 'InstanceDone', 'main:code'));
    expect(unexpected(ui.errors)).toEqual([]);
  });

  it('ship and drop, two people on one repository, both runs working at once: each run takes only its own route', async () => {
    const [a, b] = await Promise.all([s.person(), s.person()]);
    const [pa, pb] = await Promise.all([a.importWorkflow(WF), b.importWorkflow(WF)]);
    await Promise.all([a.openWorkflow(pa, 'main'), b.openWorkflow(pb, 'main')]);
    // a launch holds the checkout while it dresses and commits, so the second Run is pressed once
    // the first has its page (pressed at the same moment, the dialog says to look again)
    const ra = await a.startRun({ repo: s.repos['shop'] ?? '', inputs: ['Release 3.0'] });
    const rb = await b.startRun({ repo: s.repos['shop'] ?? '', inputs: ['Release 3.1'] });
    await Promise.all([ra.decide('main.review', 'Ship'), rb.decide('main.review', 'Drop')]);
    await Promise.all([ra.waitForStatus(/done/i), rb.waitForStatus(/^cancelled$/i)]);

    const [ea, eb] = await Promise.all([events(a, ra.id), events(b, rb.id)]);
    expectFaithful(ea, WF);
    expectFaithful(eb, WF);
    expect(ofType(ea, 'RunEnded')[0]?.['result']).toBe('success');
    expect(ofType(eb, 'RunEnded')[0]?.['result']).toBe('cancelled');
    expect(doneOrder(ea)).toContain('main:done');
    expect(doneOrder(ea)).not.toContain('main:dropped');
    expect(doneOrder(eb)).toContain('main:dropped');
    expect(doneOrder(eb)).not.toContain('main:done');
    // each run has its own branch, and neither wrote into the other's files
    const branchOf = (evs: typeof ea) => (ofType(evs, 'RunStarted')[0]?.['place'] as { branch: string }).branch;
    expect(branchOf(ea)).not.toBe(branchOf(eb));
    expect(unexpected([...a.errors, ...b.errors])).toEqual([]);
  });
});
