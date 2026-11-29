import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { WorkflowFile } from '@flowbench/schema';
import example from '../../../skills/flowbench-author/example.workflow.json' with { type: 'json' };
import { claudeMiddleware, contextLine, memoryStore, runTurn, studioTools, systemPrompt, type StudioEvent, type TurnRequest } from '../src/index.js';

const DOC = example as unknown as WorkflowFile;

describe('memoryStore + studioTools', () => {
  it('the flowbench tools edit the open document and every write is a doc event', async () => {
    const events: StudioEvent[] = [];
    const store = memoryStore(structuredClone(DOC), (doc) => events.push({ type: 'doc', doc }));
    const tools = studioTools(store, (e) => events.push(e));
    expect(tools.map((t) => t.name)).not.toContain('diff');
    const setHarness = tools.find((t) => t.name === 'set_harness')!;
    const r = await setHarness.handler({ file: 'workflow.json', description: 'Changed by Claude' } as never, undefined);
    expect(r.isError).toBeUndefined();
    expect(store.current().harness.description).toBe('Changed by Claude');
    expect(events.map((e) => e.type)).toEqual(['doc', 'tool']);
    expect(events[1]).toMatchObject({ type: 'tool', name: 'set_harness', ok: true, valid: true });
    expect(DOC.harness.description).not.toBe('Changed by Claude'); // the input is never mutated

    const bad = await tools.find((t) => t.name === 'remove_step')!.handler({ file: 'workflow.json', id: 'nope' } as never, undefined);
    expect(bad.isError).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: 'tool', name: 'remove_step', ok: false });
  });

  it('tells Claude what the canvas shows and how to work', () => {
    expect(contextLine({ message: 'x', doc: DOC, context: { workflow: 'main', selection: { kind: 'step', id: 'code' } } })).toBe('[Editor: the canvas shows workflow "main"; the selected block is "code".]\n\n');
    expect(contextLine({ message: 'x', doc: DOC })).toBe('');
    const p = systemPrompt();
    expect(p).toMatch(/pass file "workflow\.json"/);
    expect(p).toMatch(/# Author a FlowBench workflow/); // the skill is included
  });
});

describe('runTurn', () => {
  it('turns SDK messages into panel events and passes a locked-down session', async () => {
    const events: StudioEvent[] = [];
    let seen: { prompt: unknown; options: Record<string, unknown> } | undefined;
    const fakeQuery = ((p: { prompt: unknown; options: Record<string, unknown> }) => {
      seen = p;
      return (async function* () {
        yield { type: 'system', subtype: 'init', session_id: 's-1' };
        yield { type: 'stream_event', parent_tool_use_id: null, session_id: 's-1', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Done.' } } };
        yield { type: 'result', subtype: 'success', is_error: false, result: 'Done.', session_id: 's-1', total_cost_usd: 0.01, num_turns: 2 };
      })();
    }) as never;
    const req: TurnRequest = { message: 'Hi', doc: DOC, sessionId: 'old', context: { workflow: 'main' } };
    await runTurn(req, { emit: (e) => events.push(e), queryFn: fakeQuery });
    expect(events).toEqual([
      { type: 'session', id: 's-1' },
      { type: 'text', text: 'Done.' },
      { type: 'done', ok: true, costUsd: 0.01, turns: 2 },
    ]);
    const sentMessages: Array<{ message: { content: Array<{ text?: string }> } }> = [];
    for await (const m of seen!.prompt as AsyncIterable<(typeof sentMessages)[number]>) sentMessages.push(m);
    expect(sentMessages).toHaveLength(1);
    expect(sentMessages[0]!.message.content.at(-1)!.text).toBe('[Editor: the canvas shows workflow "main".]\n\nHi');
    expect(seen!.options).toMatchObject({ tools: [], allowedTools: ['mcp__flowbench__*'], settingSources: [], resume: 'old' });
  });

  it('reports a failure as a done event', async () => {
    const events: StudioEvent[] = [];
    const failing = (() => ({
      [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(new Error('Not signed in')) }),
    })) as never;
    await runTurn({ message: 'Hi', doc: DOC }, { emit: (e) => events.push(e), queryFn: failing });
    expect(events).toEqual([{ type: 'done', ok: false, error: 'Not signed in' }]);
  });
});

describe('claudeMiddleware over HTTP', () => {
  let server: Server;
  let port: number;
  beforeAll(async () => {
    const mw = claudeMiddleware({
      readDirs: [],
      run: async (req, o) => {
        o.emit({ type: 'session', id: 'abc' });
        o.emit({ type: 'doc', doc: { ...req.doc, root: req.message } as WorkflowFile });
        o.emit({ type: 'done', ok: true });
      },
    });
    server = createServer((req, res) => void mw(req, res, () => {
      res.statusCode = 418;
      res.end('next');
    }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  const call = (method: string, path: string, body?: unknown) =>
    new Promise<{ status: number; text: string; type: string }>((resolve, reject) => {
      const rq = request({ host: '127.0.0.1', port, method, path, headers: { 'content-type': 'application/json' } }, (res) => {
        let text = '';
        res.on('data', (c) => (text += c));
        res.on('end', () => resolve({ status: res.statusCode!, text, type: String(res.headers['content-type']) }));
      });
      rq.on('error', reject);
      rq.end(body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body));
    });

  it('answers status, refuses bad turns and passes other paths on', async () => {
    expect(await call('GET', '/__flowbench/claude/status')).toMatchObject({ status: 200, text: '{"ok":true,"version":"0.1.0","readDirs":[]}' });
    expect((await call('POST', '/__flowbench/claude/turn', '{nope')).status).toBe(400);
    expect((await call('POST', '/__flowbench/claude/turn', { message: ' ', doc: {} })).status).toBe(400);
    expect((await call('GET', '/__flowbench/claude/turn')).status).toBe(404);
    expect(await call('GET', '/index.html')).toMatchObject({ status: 418, text: 'next' });
  });

  it('streams a turn as NDJSON', async () => {
    const r = await call('POST', '/__flowbench/claude/turn', { message: 'main', doc: DOC });
    expect(r.status).toBe(200);
    expect(r.type).toMatch(/application\/x-ndjson/);
    const events = r.text.trim().split('\n').map((l) => JSON.parse(l) as StudioEvent);
    expect(events.map((e) => e.type)).toEqual(['session', 'doc', 'done']);
  });
});
