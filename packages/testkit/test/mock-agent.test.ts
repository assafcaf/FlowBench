import { client, methods, ndJsonStream, PROTOCOL_VERSION } from '@agentclientprotocol/sdk';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { MOCK_AGENT, connect, mockLaunch, mockScript, transcript } from '../src/acp/client.js';
import { outputsOf, questionPathOf } from '../src/acp/mock-agent.mjs';

const BRIEF = ['Write the note.', '', 'Reads:', '- topics (topics: one per line): `.work/runs/r1/topics.md`', '', 'Writes:', '- note (note: a short note): `.work/runs/r1/note.md`', '- list (list): `.work/runs/r1/items.md`; one item per line matching `^- `', '', 'Done when:', '- it exists'].join('\n');

async function session(script: Parameters<typeof mockScript>[0]) {
  const s = mockScript(script);
  const cwd = mkdtempSync(join(tmpdir(), 'fb-cwd-'));
  const c = connect(mockLaunch(s.path), cwd);
  await c.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
  const { sessionId } = await c.request<{ sessionId: string }>('session/new', { cwd, mcpServers: [] });
  return { c, s, cwd, sessionId, prompt: (text: string) => c.request<{ stopReason: string; usage?: Record<string, number> }>('session/prompt', { sessionId, prompt: [{ type: 'text', text }] }) };
}

describe('mock ACP agent', () => {
  it('finds the paths a brief asks to be written, and only those', () => {
    expect(outputsOf(BRIEF)).toEqual(['.work/runs/r1/note.md', '.work/runs/r1/items.md']);
  });

  it('writes the brief outputs and ends its turn by default', async () => {
    const { c, s, cwd, prompt } = await session({});
    const r = await prompt(BRIEF);
    expect(r.stopReason).toBe('end_turn');
    expect(existsSync(join(cwd, '.work/runs/r1/note.md'))).toBe(true);
    expect(readFileSync(join(cwd, '.work/runs/r1/items.md'), 'utf8')).toMatch(/^- item one$/m);
    const t = await transcript(s.record);
    expect(t.find((x) => x['kind'] === 'prompt')?.['prompt']).toBe(BRIEF);
    c.close();
  });

  it('plays its turns in order: asks, then writes with usage after the answer', async () => {
    const { c, cwd, prompt, sessionId } = await session({ default: [{ ask: 'Apple or pear?' }, { write: 'outputs', usage: { inputTokens: 120, outputTokens: 30 } }] });
    const first = await prompt(BRIEF);
    expect(first.stopReason).toBe('end_turn');
    expect(existsSync(join(cwd, '.work/runs/r1/note.md'))).toBe(false);
    expect(c.updates.some((u) => u.sessionId === sessionId && JSON.stringify(u.update).includes('Apple or pear?'))).toBe(true);
    const second = await prompt('Apple.');
    expect(second.usage).toMatchObject({ inputTokens: 120, outputTokens: 30, totalTokens: 150 });
    expect(c.updates.some((u) => u.update['sessionUpdate'] === 'usage_update')).toBe(true);
    expect(existsSync(join(cwd, '.work/runs/r1/note.md'))).toBe(true);
    c.close();
  });

  it('picks turns by the first prompt, and reports each stop reason', async () => {
    const { c, prompt } = await session({ rules: [{ match: 'refuse me', turns: [{ stop: 'refusal', write: false }] }], default: [{ stop: 'max_tokens', write: false }] });
    expect((await prompt('please refuse me')).stopReason).toBe('refusal');
    c.close();
    const b = await session({ rules: [{ match: 'refuse me', turns: [{ stop: 'refusal' }] }], default: [{ stop: 'max_tokens', write: false }] });
    expect((await b.prompt('anything else')).stopReason).toBe('max_tokens');
    b.c.close();
  });

  it('writes a question to the file the brief names for asking, and nothing else', async () => {
    const brief = `${BRIEF}\n\nAsking: when you need the person to decide something before you can finish, write your question to \`../files/questions/write.md\` and end your turn.`;
    expect(questionPathOf(brief)).toBe('../files/questions/write.md');
    expect(questionPathOf(BRIEF)).toBeUndefined();
    const { c, cwd, prompt } = await session({ default: [{ ask: 'Formal or casual?' }] });
    await prompt(brief);
    expect(readFileSync(join(cwd, '../files/questions/write.md'), 'utf8')).toBe('Formal or casual?\n');
    expect(existsSync(join(cwd, '.work/runs/r1/note.md'))).toBe(false);
    c.close();
  });

  it('writes the text a turn gives in every output', async () => {
    const { c, cwd, prompt } = await session({ default: [{ write: 'outputs', text: 'One. Two. Three.\n' }] });
    await prompt(BRIEF);
    expect(readFileSync(join(cwd, '.work/runs/r1/note.md'), 'utf8')).toBe('One. Two. Three.\n');
    c.close();
  });

  it('serves a rule with `times` to that many sessions, then the next rule (across processes)', async () => {
    const script = { rules: [{ match: 'Write the note', times: 1, turns: [{ stop: 'refusal' as const, write: false as const }] }, { match: 'Write the note', turns: [{ stop: 'max_tokens' as const, write: false as const }] }] };
    const a = await session(script);
    expect((await a.prompt(BRIEF)).stopReason).toBe('refusal');
    expect((await a.prompt('again')).stopReason).toBe('refusal'); // the session keeps its rule
    a.c.close();
    // a new process, sharing the record: the first rule is used up
    const b = mockLaunch(a.s.path);
    const c = connect(b, a.cwd);
    await c.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    const { sessionId } = await c.request<{ sessionId: string }>('session/new', { cwd: a.cwd, mcpServers: [] });
    expect((await c.request<{ stopReason: string }>('session/prompt', { sessionId, prompt: [{ type: 'text', text: BRIEF }] })).stopReason).toBe('max_tokens');
    c.close();
  });

  it('resumes a session in a new process where the last one left it, as a real agent does', async () => {
    const { c, s, cwd, prompt, sessionId } = await session({ default: [{ ask: 'Apple or pear?' }, { write: 'outputs', text: 'Pear.\n' }] });
    await prompt(BRIEF);
    c.close();
    const d = connect(mockLaunch(s.path), cwd);
    await d.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    await d.request('session/load', { sessionId, cwd, mcpServers: [] });
    await d.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'Pear.' }] });
    expect(readFileSync(join(cwd, '.work/runs/r1/note.md'), 'utf8')).toBe('Pear.\n');
    d.close();
  });

  it('hangs until cancelled, then answers cancelled', async () => {
    // the tool call is sent just before the turn starts to hang: cancel on that signal, not after a delay
    const { c, prompt, sessionId } = await session({ default: [{ tool: 'Read', hang: true }] });
    c.onUpdate = (u) => {
      if (u.update['sessionUpdate'] === 'tool_call_update') c.notify('session/cancel', { sessionId });
    };
    const p = prompt(BRIEF);
    expect((await p).stopReason).toBe('cancelled');
    c.close();
  });

  it('crashes mid-turn with the exit code asked for', async () => {
    const { c, prompt } = await session({ default: [{ crash: 3 }] });
    await expect(prompt(BRIEF)).rejects.toThrow(/exited/);
    expect(await c.exited).toBe(3);
  });

  it('asks permission and records the answer', async () => {
    const { c, s, prompt } = await session({ default: [{ permission: 'rm -rf build' }] });
    c.onPermission = () => ({ outcome: { outcome: 'selected', optionId: 'reject' } });
    await prompt(BRIEF);
    const t = await transcript(s.record);
    expect(t.find((x) => x['kind'] === 'permission')?.['outcome']).toEqual({ outcome: 'selected', optionId: 'reject' });
    c.close();
  });

  it('speaks the protocol to the official ACP client (the one the app uses)', async () => {
    const s = mockScript({ default: [{ say: 'All done.', usage: { inputTokens: 5, outputTokens: 2 } }] });
    const cwd = mkdtempSync(join(tmpdir(), 'fb-cwd-'));
    const proc = spawn(process.execPath, [MOCK_AGENT], { cwd, env: { ...process.env, FB_MOCK_SCRIPT: s.path }, stdio: ['pipe', 'pipe', 'inherit'] });
    const { stdin, stdout } = proc; // piped by the spawn options above, so both are streams
    const stream = ndJsonStream(Writable.toWeb(stdin) as WritableStream<Uint8Array>, Readable.toWeb(stdout) as ReadableStream<Uint8Array>);
    const said: string[] = [];
    const app = client({ name: 'testkit' }).onNotification(methods.client.session.update, ({ params }) => {
      const u = params.update;
      if (u.sessionUpdate === 'agent_message_chunk' && u.content.type === 'text') said.push(u.content.text);
    });
    const conn = app.connect(stream);
    const cx = conn.agent;
    const init = await cx.request(methods.agent.initialize, { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} });
    expect(init.protocolVersion).toBeDefined();
    const { sessionId } = await cx.request(methods.agent.session.new, { cwd, mcpServers: [] });
    const done = await cx.request(methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: BRIEF }] });
    expect(done.stopReason).toBe('end_turn');
    expect(said.join('')).toContain('All done.');
    conn.close();
    proc.kill();
  });
});
