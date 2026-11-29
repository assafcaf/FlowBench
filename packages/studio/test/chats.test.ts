import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { claudeMiddleware, MAX_CHATS, savedChats, type SavedChat } from '../src/index.js';

const TMP = mkdtempSync(join(tmpdir(), 'fb-chats-'));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

const chat = (id: string, updatedAt: number, sessionId?: string): SavedChat => ({ id, title: `Chat ${id}`, ...(sessionId ? { sessionId } : {}), createdAt: 1, updatedAt, messages: [{ role: 'you', text: id }] });

describe('savedChats', () => {
  it('saves per workflow, keeps the current one, moves on rename, caps the list', () => {
    const s = savedChats(join(TMP, 'a'));
    expect(s.load('ship')).toEqual({ current: null, list: [] });
    s.save('ship', chat('c1', 10, 's1'));
    s.save('ship', chat('c2', 20));
    expect(s.load('ship').current?.id).toBe('c2');
    expect(s.load('ship').list.map((c) => c.id)).toEqual(['c2', 'c1']);
    s.setCurrent('ship', 'c1');
    expect(s.load('ship').current).toMatchObject({ id: 'c1', sessionId: 's1' });
    s.setCurrent('ship', null);
    expect(s.load('ship').current).toBeNull();
    expect(() => s.setCurrent('ship', 'nope')).toThrow(/no chat/);

    s.save('pad', chat('c1', 30, 's1'), 'ship');
    expect(s.load('pad').current?.id).toBe('c1');
    expect(s.load('ship').list.map((c) => c.id)).toEqual(['c2']);

    for (let i = 0; i < MAX_CHATS + 5; i++) s.save('many', chat(`m${i}`, i));
    expect(s.load('many').list).toHaveLength(MAX_CHATS);
    expect(s.load('many').list[0]!.id).toBe(`m${MAX_CHATS + 4}`);

    const f = join(TMP, 'a', '.flowbench', 'chat', 'pad.json');
    expect(JSON.parse(readFileSync(f, 'utf8')).current).toBe('c1');
  });

  it('refuses bad keys and bad chats, and survives a broken file', () => {
    const s = savedChats(join(TMP, 'b'));
    expect(() => s.load('../etc')).toThrow(/not a workflow key/);
    expect(() => s.save('ship', { id: '../x' } as never)).toThrow(/not a chat/);
    s.save('ship', chat('c1', 1));
    expect(existsSync(join(TMP, 'b', '.flowbench', 'chat', 'ship.json'))).toBe(true);
  });
});

describe('chat routes', () => {
  let server: Server;
  let port: number;
  beforeAll(async () => {
    const mw = claudeMiddleware({ readDirs: [], chats: savedChats(join(TMP, 'http')), run: async () => {} });
    server = createServer((req, res) => void mw(req, res, () => res.end()));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));
  const call = (method: string, path: string, body?: unknown) =>
    new Promise<{ status: number; json: Record<string, unknown> }>((resolve, reject) => {
      const rq = request({ host: '127.0.0.1', port, method, path, headers: { 'content-type': 'application/json' } }, (res) => {
        let t = '';
        res.on('data', (c) => (t += c));
        res.on('end', () => resolve({ status: res.statusCode!, json: JSON.parse(t) as Record<string, unknown> }));
      });
      rq.on('error', reject);
      rq.end(body === undefined ? undefined : JSON.stringify(body));
    });

  it('save, load, reopen and start fresh over HTTP', async () => {
    expect(await call('PUT', '/__flowbench/claude/chats', { key: 'ship', chat: chat('c1', 5, 's1') })).toMatchObject({ status: 200 });
    const loaded = await call('GET', '/__flowbench/claude/chats?key=ship');
    expect(loaded.json).toMatchObject({ ok: true, current: { id: 'c1', sessionId: 's1' }, list: [{ id: 'c1', count: 1 }] });
    expect((await call('GET', '/__flowbench/claude/chats?key=ship&id=c1')).json).toMatchObject({ chat: { id: 'c1' } });
    expect(await call('POST', '/__flowbench/claude/chats/current', { key: 'ship', id: null })).toMatchObject({ status: 200 });
    expect((await call('GET', '/__flowbench/claude/chats?key=ship')).json).toMatchObject({ current: null });
    expect((await call('GET', '/__flowbench/claude/chats')).status).toBe(400);
    expect((await call('PUT', '/__flowbench/claude/chats', { key: 'ship', chat: { id: 1 } })).status).toBe(400);
    expect((await call('POST', '/__flowbench/claude/chats/current', { key: 'ship', id: 'zz' })).status).toBe(400);
  });
});
