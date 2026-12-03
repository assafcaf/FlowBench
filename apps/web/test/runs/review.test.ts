/** Review on the run page (docs/run-view-spec.md §Review): the talk it opens and what it sends. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ASSISTANT_LIMITS, type Conversation } from '@flowbench/contracts';
import type { RunReview } from '@flowbench/run-view';
import type { Lane, NeedsItem, StepRow, TranscriptLine } from '@flowbench/schema';
import { REVIEW_PROFILE, TALK_TEXT, reviewDoc, reviewMessage, runRecord } from '../../src/runs/review';
import { listReviewTalks, openReviewTalk } from '../../src/runs/talks';
import { parseLocation, reviewHref, runHref } from '../../src/store/route';

const AT = '2026-12-03T10:00:00.000Z';

const review: RunReview = {
  runId: 'r1',
  workflow: 'Feature',
  version: 3,
  end: 'abandoned',
  result: 'abandoned',
  startedAt: AT,
  lastAt: AT,
  ms: 600_000,
  waitedMs: 60_000,
  tokens: 1500,
  checks: [
    { id: 'order', ok: true, text: 'Every step started after the stages before it had finished', checked: 3, issues: [], more: 0 },
    { id: 'agents', ok: false, text: 'Each agent step was worked by the agent it names', checked: 1, issues: [{ text: 'x worked at Design; the workflow names y', step: 'design', at: AT }], more: 2 },
  ],
  steps: [
    { id: 'design', name: 'Design', kind: 'agent', state: 'done', runs: 2, ms: 120_000, waitedMs: 0, tokens: 1500, turns: 2, halts: 0, asked: 0, models: ['m-1'] },
    { id: 'ok', name: 'Review', kind: 'gate', state: 'not-reached', runs: 0, ms: 0, waitedMs: 0, turns: 0, halts: 0, asked: 0, models: [] },
  ],
  notes: [{ id: 'loop:x', kind: 'loop', title: 'Review sent Design back twice (it allows 3)', refs: [{ text: 'Last feedback: Bigger', step: 'design' }] }],
};

const step = (o: Partial<StepRow>): StepRow => ({ key: 'main.design', name: 'Design', kind: 'agent', depth: 0, ...o });
const lane: Lane = { id: 'e-main.design#1', key: 'main.design', kind: 'agent', who: 'designer', state: 'done' };
const item: NeedsItem = { id: 'q1', rid: 'run-1', kind: 'question', step: 'Design', question: 'Which colour?', answers: [], show: [], since: AT, answered: { answer: 'reply', label: 'Send', comment: 'Blue', at: AT, by: 'you' } };
const line = (o: Partial<TranscriptLine>): TranscriptLine => ({ at: AT, kind: 'text', text: '', ...o });
const run = { workflow: 'Feature', request: 'Add CSV export', steps: [step({ status: 'done' }), step({ key: 'main.ok', name: 'Review', kind: 'gate', gate: { decision: 'needs-work', comment: 'Bigger' } })], items: [item], lanes: [lane] };

describe('what Talk it through sends', () => {
  it('the review as Markdown: how it ended, each check with what did not hold, the steps, what stood out', () => {
    const doc = reviewDoc(review);
    expect(doc).toContain('# Review of a run of Feature (v3)');
    expect(doc).toContain('- Did not hold: Each agent step was worked by the agent it names (1 looked at)');
    expect(doc).toContain('  - x worked at Design; the workflow names y (at Design)');
    expect(doc).toContain('  - and 2 more');
    expect(doc).toContain('| Design | agent | done | 2 | 2 min | 0 s | 2k | 2 | m-1 |');
    expect(doc).toContain('- Review sent Design back twice (it allows 3)\n  - Last feedback: Bigger (at Design)');
  });

  it('the record: the request, the steps, questions and answers, then what happened in order (thoughts left out)', () => {
    const rec = runRecord(run, [line({ kind: 'milestone', text: 'Design started' }), line({ text: 'I wrote it.', lane: lane.id }), line({ kind: 'thought', text: 'hmm', lane: lane.id }), line({ kind: 'tool', text: 'Bash: npm test', ok: false, error: 'exit 1\nmore', lane: lane.id }), line({ kind: 'you', text: 'Go on', lane: lane.id })]);
    expect(rec).toContain('## What the person asked\n\nAdd CSV export');
    expect(rec).toContain('- Review (gate): not reached · decided needs-work: Bigger');
    expect(rec).toContain('- Design asked (question): Which colour?\n  Answered Send: Blue');
    expect(rec).toContain(`${AT} · designer said:\nI wrote it.`);
    expect(rec).toContain(`${AT} · designer used Bash: npm test (failed: exit 1)`);
    expect(rec).toContain(`${AT} · the person to designer: Go on`);
    expect(rec).not.toContain('hmm');
  });

  it('a record over its bound keeps its start and its end and says how much was left out', () => {
    const many = Array.from({ length: 2000 }, (_, k) => line({ kind: 'milestone', text: `step ${String(k)} ${'x'.repeat(80)}` }));
    const rec = runRecord(run, many, 20_000);
    expect(rec.length).toBeLessThanOrEqual(20_000);
    expect(rec).toContain('step 0 ');
    expect(rec).toContain('step 1999 ');
    expect(rec).toMatch(/\[\d+ lines left out here\]/);
  });

  it('the message: the person’s words and two text attachments, each within the Assistant’s bound', () => {
    const m = reviewMessage(review, run, Array.from({ length: 50_000 }, () => line({ kind: 'milestone', text: 'y'.repeat(40) })));
    expect(m.text).toBe(TALK_TEXT);
    expect(m.attachments.map((a) => a.name)).toEqual(['review.md', 'run-record.md']);
    for (const a of m.attachments) expect(a.kind === 'text' && a.text.length <= ASSISTANT_LIMITS.textAttachmentChars).toBe(true);
  });
});

describe('the review talk through the door', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  const convo = (o: Partial<Conversation> = {}): Conversation => ({ id: 'c1', profile: REVIEW_PROFILE, ref: 'run-1', title: 'Looking back at the run', state: 'idle', last: 0, turns: 0, createdAt: AT, updatedAt: AT, ...o });

  it('lists the run’s review talks by profile and ref, and opens one with the review attached', async () => {
    const seen: Array<{ url: string; method: string; body: unknown }> = [];
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      seen.push({ url: url.replace('/__flowbench/gateway/v1/assistant', ''), method: init.method ?? 'GET', body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
      if (url.includes('/conversations?')) return Promise.resolve(json({ conversations: [convo(), convo({ id: 'c2', ref: 'run-12' })] }));
      if (url.endsWith('/conversations')) return Promise.resolve(json(convo()));
      return Promise.resolve(json({ conversation: 'c1', turn: 't1', seq: 1 }));
    });
    expect((await listReviewTalks('run-1')).map((t) => t.id)).toEqual(['c1']);
    expect(seen[0]?.url).toBe('/conversations?profile=run-review&ref=run-1&limit=20');
    const m = reviewMessage(review, run, []);
    expect(await openReviewTalk('run-1', m)).toBe('c1');
    expect(seen.slice(1).map((s) => [s.method, s.url, s.body])).toEqual([
      ['POST', '/conversations', { profile: 'run-review', ref: 'run-1', title: 'Looking back at the run' }],
      ['POST', '/conversations/c1/turns', m],
    ]);
  });
});

describe('the review has its own address in the run', () => {
  it('…/runs/<rid>/review opens the run on its review, and goes back', () => {
    expect(reviewHref('r1', 'demo')).toBe('#/p/demo/runs/r1/review');
    expect(parseLocation(reviewHref('r 1', 'demo')).route).toEqual({ screen: 'run', rid: 'r 1', review: true });
    expect(parseLocation(runHref('r1', 'demo')).route).toEqual({ screen: 'run', rid: 'r1' });
    expect(parseLocation('#/p/demo/runs/r1/review/more').route).toMatchObject({ screen: 'notfound' });
  });
});
