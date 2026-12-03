import type { AssistantEvent, Conversation } from '@flowbench/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { aboutOf, answerTalkPermission, backoff, followTalk, getTalk, linesOf, listTalks, openTalk, refOf, sayInTalk, stopTalk, talkOf, value } from '../../src/runs/talks';
import { ServerError } from '../../src/server/http';

const AT = '2026-12-03T10:00:00.000Z';
const LATER = '2026-12-03T10:05:00.000Z';
const convo = (o: Partial<Conversation> = {}): Conversation => ({ id: 'c1', profile: 'run-ask', ref: 'run-1', title: 'Why did it halt?', state: 'idle', last: 0, turns: 1, createdAt: AT, updatedAt: AT, ...o });
let seq = 0;
const ev = (o: Record<string, unknown>, turn = 't1'): AssistantEvent => ({ seq: ++seq, at: AT, conversation: 'c1', turn, ...o }) as AssistantEvent;

describe('Ask on the Assistant: the pure parts', () => {
  it('a talk is about its run, and the card it was opened from when that fits a ref', () => {
    expect(refOf('run-1')).toBe('run-1');
    expect(refOf('run-1', 'h1')).toBe('run-1:h1');
    expect(refOf('run-1', 'has spaces')).toBe('run-1');
    expect(aboutOf('run-1', 'run-1')).toEqual({ mine: true });
    expect(aboutOf('run-1', 'run-1:h1')).toEqual({ mine: true, about: 'h1' });
    expect(aboutOf('run-1', 'run-12')).toEqual({ mine: false });
    expect(aboutOf('run-1', undefined)).toEqual({ mine: false });
  });

  it('a conversation is the Talk the panel shows: working, the open question, the last failure', () => {
    expect(talkOf('run-1', convo({ ref: 'run-1:h1', state: 'running' }))).toEqual({ id: 'c1', rid: 'run-1', title: 'Why did it halt?', startedAt: AT, lastAt: AT, about: 'h1', working: true });
    const q = ev({ type: 'question', question: 'q1', title: 'Run npm test?', detail: 'npm test', options: [{ id: 'yes', label: 'Allow', kind: 'allow_once' }, { id: 'no', label: 'Deny' }] });
    const asking = [ev({ type: 'turn.started', by: 'me', text: 'Why?', attachments: [] }), { ...q, at: LATER }];
    expect(talkOf('run-1', convo(), asking)).toMatchObject({
      working: true,
      lastAt: LATER,
      permission: { id: 'q1', title: 'Run npm test?', detail: 'npm test', options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Deny' }] },
    });
    const failed = [...asking, ev({ type: 'answered', question: 'q1', option: 'yes', by: 'person' }), ev({ type: 'turn.ended', outcome: 'failed', error: 'The agent quit.' })];
    const t = talkOf('run-1', convo(), failed);
    expect([t.working, t.permission, t.note]).toEqual([undefined, undefined, 'The agent quit.']);
    expect(talkOf('run-1', convo(), [...failed, ev({ type: 'turn.ended', outcome: 'failed' })]).note).toBe('The turn failed.');
    expect(talkOf('run-1', convo(), [...failed, ev({ type: 'turn.started', by: 'me', text: 'Again', attachments: [] })]).note).toBeUndefined();
  });

  it("the events are the talk's lines: your words, the agent's merged, tools by call, notices and failures", () => {
    const lines = linesOf([
      ev({ type: 'turn.started', by: 'me', text: 'Why?', attachments: [] }),
      ev({ type: 'session', session: 's1', resumed: false }),
      ev({ type: 'text', text: 'Let me ', thought: true }),
      ev({ type: 'text', text: 'look.', thought: true }),
      ev({ type: 'text', text: 'It ', thought: false }),
      ev({ type: 'text', text: 'halted.', thought: false }),
      ev({ type: 'text', text: 'Sub', thought: false, parent: 'p1' }),
      ev({ type: 'plan', entries: [] }),
      ev({ type: 'tool', call: 'k1', title: 'Read fb.json', kind: 'read', status: 'running' }),
      ev({ type: 'tool', call: 'k1', title: 'Read .flowbench/fb.json', status: 'completed' }),
      ev({ type: 'tool', call: 'k2', title: 'npm test', status: 'failed', error: 'exit 1' }),
      ev({ type: 'notice', text: 'A bound was reached.' }),
      ev({ type: 'text', text: 'Done.', thought: false }),
      ev({ type: 'turn.ended', outcome: 'done' }),
      ev({ type: 'turn.ended', outcome: 'failed', error: 'Quit.' }),
      ev({ type: 'turn.ended', outcome: 'failed' }),
      ev({ type: 'turn.ended', outcome: 'interrupted' }),
      ev({ type: 'text', text: 'Next turn', thought: false }, 't2'),
    ]);
    expect(lines.map((l) => [l.kind, l.text, l.ok, l.act, l.error])).toEqual([
      ['you', 'Why?', undefined, undefined, undefined],
      ['thought', 'Let me look.', undefined, undefined, undefined],
      ['text', 'It halted.', undefined, undefined, undefined],
      ['text', 'Sub', undefined, undefined, undefined],
      ['tool', 'Read .flowbench/fb.json', true, 'read', undefined],
      ['tool', 'npm test', false, undefined, 'exit 1'],
      ['notice', 'A bound was reached.', undefined, undefined, undefined],
      ['text', 'Done.', undefined, undefined, undefined],
      ['notice', 'Quit.', undefined, undefined, undefined],
      ['notice', 'The turn failed.', undefined, undefined, undefined],
      ['notice', 'The Assistant stopped while it answered.', undefined, undefined, undefined],
      ['text', 'Next turn', undefined, undefined, undefined],
    ]);
  });

  it('a refusal is the app error, with a status a caller can read; a stream drop waits longer each time', async () => {
    await expect(value(Promise.resolve({ ok: true as const, value: 1 }))).resolves.toBe(1);
    for (const [code, status] of [['not_found', 404], ['unavailable', 503], ['invalid', 400]] as const) {
      const e = await value(Promise.resolve({ ok: false as const, error: { code, message: 'No.', retryable: false } })).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(ServerError);
      expect([(e as ServerError).message, (e as ServerError).status]).toEqual(['No.', status]);
    }
    expect([backoff(1), backoff(2), backoff(10)]).toEqual([500, 1000, 30_000]);
  });
});

describe('Ask on the Assistant: through the door', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const door = (answer: (url: string, init: RequestInit) => Response) => {
    const seen: Array<{ url: string; method: string; body: unknown }> = [];
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      seen.push({ url, method: init.method ?? 'GET', body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
      return Promise.resolve(answer(url, init));
    });
    return seen;
  };
  const turn = { conversation: 'c1', turn: 't1', seq: 1 };

  it("lists the run's talks, opens one about a card with its first message, says, answers and stops", async () => {
    seq = 0;
    const q = ev({ type: 'question', question: 'q1', title: 'Allow?', options: [{ id: 'yes', label: 'Allow' }] });
    const seen = door((url, init) => {
      if (url.includes('/conversations?')) return json({ conversations: [convo(), convo({ id: 'c2', ref: 'run-1:h1' }), convo({ id: 'c3', ref: 'run-2' })] });
      if (url.endsWith('/conversations') && init.method === 'POST') return json(convo({ ref: 'run-1:h1' }));
      if (url.includes('/events')) return json({ conversation: 'c1', events: [q], last: 1 });
      if (init.method === 'POST') return json(turn);
      return json(convo());
    });
    expect((await listTalks('run-1')).map((t) => [t.id, t.about])).toEqual([
      ['c1', undefined],
      ['c2', 'h1'],
    ]);
    expect(seen[0]?.url).toBe('/__flowbench/gateway/v1/assistant/conversations?profile=run-ask&limit=100');
    expect(await openTalk('run-1', 'Why?', 'h1')).toBe('c1');
    expect(seen.slice(1).map((s) => [s.method, s.url.replace('/__flowbench/gateway/v1/assistant', ''), s.body])).toEqual([
      ['POST', '/conversations', { profile: 'run-ask', ref: 'run-1:h1' }],
      ['POST', '/conversations/c1/turns', { text: 'Why?' }],
    ]);
    const got = await getTalk('run-1', 'c1');
    expect([got.talk.permission?.id, got.lines, got.events]).toEqual(['q1', [], [q]]);
    await sayInTalk('c1', 'More?');
    await answerTalkPermission('c1', 'yes');
    await stopTalk('c1');
    expect(seen.filter((s) => s.method === 'POST').map((s) => [s.url.split('/').pop(), s.body])).toEqual([
      ['conversations', { profile: 'run-ask', ref: 'run-1:h1' }],
      ['turns', { text: 'Why?' }],
      ['turns', { text: 'More?' }],
      ['answers', { question: 'q1', option: 'yes' }],
      ['stop', {}],
    ]);
  });

  it('reads a long log page by page; an answer with nothing asked is refused in words', async () => {
    seq = 0;
    const a = ev({ type: 'notice', text: 'one' });
    const b = ev({ type: 'notice', text: 'two' });
    door((url) => {
      if (url.includes('/events?after=0')) return json({ conversation: 'c1', events: [a], last: 2 });
      if (url.includes('/events?after=1')) return json({ conversation: 'c1', events: [b], last: 2 });
      return json(convo());
    });
    expect((await getTalk('run-1', 'c1')).lines.map((l) => l.text)).toEqual(['one', 'two']);
    await expect(answerTalkPermission('c1', 'yes')).rejects.toThrow('Nothing waits on an answer in this talk.');
  });

  it('follows the stream from the last event read and shows the talk after each event', async () => {
    seq = 0;
    const first = ev({ type: 'turn.started', by: 'me', text: 'Why?', attachments: [] });
    const said = ev({ type: 'text', text: 'Because.', thought: false });
    const ended = ev({ type: 'turn.ended', outcome: 'done' });
    const frames = [`id: 2\nevent: assistant\ndata: ${JSON.stringify(said)}\n\n`, `event: delta\ndata: ${JSON.stringify({ conversation: 'c1', turn: 't1', text: 'x', thought: false })}\n\n`, `id: 3\nevent: assistant\ndata: ${JSON.stringify(ended)}\n\n`];
    let opened = 0;
    const heard: string[] = [];
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
      opened++;
      heard.push((init.headers as Record<string, string>)['last-event-id'] ?? '');
      if (opened > 1) return Promise.resolve(json({ code: 'not_found', message: 'Gone.', retryable: false }, 404));
      return Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            start(c) {
              for (const f of frames) c.enqueue(new TextEncoder().encode(f));
              c.close();
            },
          }),
          { status: 200 },
        ),
      );
    });
    const shown: Array<[boolean | undefined, string[]]> = [];
    const waits: number[] = [];
    await followTalk('run-1', convo(), [first], new AbortController().signal, (t, l) => shown.push([t.working, l.map((x) => x.text)]), (ms) => {
      waits.push(ms);
      return Promise.resolve();
    });
    expect(shown).toEqual([
      [true, ['Why?', 'Because.']],
      [undefined, ['Why?', 'Because.']],
    ]);
    expect(heard).toEqual(['1', '3']);
    expect(waits).toEqual([500]);
    // the default wait is a real timer; a stream refused at once never waits
    vi.stubGlobal('fetch', () => Promise.resolve(json({ code: 'not_found', message: 'Gone.', retryable: false }, 404)));
    await followTalk('run-1', convo(), [], new AbortController().signal, () => undefined);
  });
});
