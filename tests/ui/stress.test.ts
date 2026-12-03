/**
 * Many runs at once through the UI (S08, S11, S12): three people in their own browsers each start
 * two runs of the copies workflow at the same moment, on three repositories. Every run reaches its
 * gate with all its copies done, each run's fan-out limit holds by agent turns, every run's tokens
 * add up to the same figure (the same work), and all six finish once approved. FB_UI_STRESS_RUNS
 * raises the runs per person.
 */
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { MockRecord } from './support/agent.js';
import type { RunPage } from './support/app.js';
import { maxConcurrentTurns } from './support/facts.js';
import { skipReason, STACK, unexpected, useSuite, WORKFLOWS } from './support/suite.js';

const PER_PERSON = Number(process.env['FB_UI_STRESS_RUNS'] ?? 2);
const PEOPLE = ['ana', 'ben', 'cy'] as const;
const skip = skipReason({ real: false });
const s = useSuite('stress', {
  repos: Object.fromEntries(PEOPLE.map((p) => [`repo-${p}`, { 'README.md': `# ${p}\n` }])),
  mock: {
    rules: [
      { match: 'List exactly three', turns: [{ write: 'outputs', text: '- one\n- two\n- three\n', usage: { inputTokens: 300, outputTokens: 30 } }] },
      { match: 'Write a short note', turns: [{ delayMs: 300, write: 'outputs', text: 'A. B. C.\n', usage: { inputTokens: 400, outputTokens: 40 } }] },
    ],
  },
});

/**
 * The records of one run. Services: the session works in the run's own checkout, named by the run's
 * id. Legacy: the prompt names the run's own files (its short id, in its repository's folder).
 */
function ofRun(records: readonly MockRecord[], run: RunPage): MockRecord[] {
  const short = run.id.replace(/^[0-9a-f]+-/, '');
  const ours = (r: MockRecord): boolean =>
    STACK === 'services' ? (r.cwd ?? '').split(/[\\/]/).includes(run.id) : r.prompt?.includes(short) === true && r.prompt.includes(run.repo);
  const mine = new Set(records.filter((r) => r.kind === 'prompt' && ours(r)).map((r) => r.sessionId));
  return records.filter((r) => mine.has(r.sessionId));
}

describe.skipIf(skip !== undefined)(`${PEOPLE.length * PER_PERSON} runs at once on ${STACK}`, () => {
  it('every run reaches its gate, keeps its limit, and finishes', async () => {
    const people = await Promise.all(PEOPLE.map(() => s.person()));
    const runs: RunPage[] = (
      await Promise.all(
        people.map(async (ui, i) => {
          const project = await ui.importWorkflow(join(WORKFLOWS, 'copies.json'));
          const mine: RunPage[] = [];
          for (let k = 0; k < PER_PERSON; k++) {
            await ui.openWorkflow(project, 'main');
            mine.push(await ui.startRun({ repo: s.repos[`repo-${PEOPLE[i] ?? ''}`] ?? '', inputs: [`Batch ${String(k)} for ${PEOPLE[i] ?? ''}`] }));
          }
          return mine;
        }),
      )
    ).flat();
    expect(new Set(runs.map((r) => r.id)).size).toBe(PEOPLE.length * PER_PERSON);

    // each person looks at each of their runs in turn (one page per person)
    const metas: string[] = [];
    for (const run of runs) {
      await run.open();
      await run.waitForStep('main.ok', 'needs-you');
      expect((await run.copies('main.each')).map((c) => c.state)).toEqual(['done', 'done', 'done']);
      const mine = ofRun(s.mock.records(), run);
      // the attribution found this run's own writers (one per copy), so the limit below is not vacuous
      expect(new Set(mine.filter((r) => r.kind === 'prompt' && r.prompt?.includes('Write a short note') === true).map((r) => r.sessionId)).size).toBe(3);
      expect(maxConcurrentTurns(mine, /Write a short note/)).toBeLessThanOrEqual(2);
      metas.push((/[\d.]+k? tokens in · [\d.]+k? out/.exec(await run.meta()) ?? [''])[0]);
    }
    // the same work everywhere: 300 + 3 × 400 in, 30 + 3 × 40 out
    expect(new Set(metas)).toEqual(new Set(['1.5k tokens in · 150 out']));

    for (const run of runs) {
      await run.open();
      await run.decide('main.ok', 'Approve');
    }
    for (const run of runs) {
      await run.open();
      await run.waitForStatus(/done/i);
    }
    for (const ui of people) expect(unexpected(ui.errors)).toEqual([]);
  });
});
