import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { AssistantStore, StoreFault } from '../src/store.js';
import { T0 } from './support.js';

const at = new Date(T0).toISOString();
const notice = (conversation: string, text = 'n') => ({ type: 'notice' as const, at, conversation, turn: 't1', text });

function made(store: AssistantStore, id = 'c1', person = 'assaf'): void {
  store.create({ id, person, profile: 'ask', ref: undefined, title: 'T', titled: true, createdAt: T0 });
}

describe('the Assistant store', () => {
  it('gives each event the next seq of its conversation, and applies the patch with them', () => {
    const s = new AssistantStore(':memory:');
    made(s);
    made(s, 'c2');
    const a = s.append('c1', [notice('c1', 'a'), notice('c1', 'b')], T0 + 1, { state: 'running', turn: 't1', session: 's1', turns: 1, title: 'New' });
    s.append('c2', [notice('c2')], T0 + 1);
    const b = s.append('c1', [notice('c1', 'c')], T0 + 2, { state: 'idle', turn: null, session: null });
    expect([...a, ...b].map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(s.events('c1', 1, 10).map((e) => e.seq)).toEqual([2, 3]);
    expect(s.events('c1', 0, 2)).toHaveLength(2);
    expect(s.conversation('c1')).toMatchObject({ last: 3, state: 'idle', turn: undefined, session: undefined, turns: 1, title: 'New', titled: true, updatedAt: T0 + 2 });
    expect(s.conversation('c2')?.last).toBe(1);
    expect(s.append('c1', [], T0 + 3)).toEqual([]);
  });

  it('proves every event before it is written, and writes none of a batch that breaks the contract', () => {
    const s = new AssistantStore(':memory:');
    made(s);
    expect(() => s.append('c1', [notice('c1'), { ...notice('c1'), text: '' }], T0)).toThrow(StoreFault);
    expect(() => s.append('c1', [notice('c2')], T0)).toThrow(/appended to c1/);
    expect(() => s.append('nope', [notice('nope')], T0)).toThrow(/not in the Assistant database/);
    expect(s.events('c1', 0, 10)).toEqual([]);
    expect(s.conversation('c1')?.last).toBe(0);
  });

  it('refuses rows it cannot read, naming what', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fb-as-store-'));
    const path = join(dir, 'assistant.db');
    const s = new AssistantStore(path);
    made(s);
    s.append('c1', [notice('c1')], T0);
    s.close();
    const raw = new Database(path);
    raw.prepare(`UPDATE events SET body = 'not json' WHERE seq = 1`).run();
    raw.prepare(`UPDATE conversations SET state = 'lost'`).run();
    raw.close();
    const again = new AssistantStore(path);
    expect(() => again.events('c1', 0, 10)).toThrow(/not JSON/);
    expect(() => again.conversation('c1')).toThrow(/cannot read/);
    again.close();
    const raw2 = new Database(path);
    raw2.prepare(`UPDATE conversations SET state = 'idle'`).run();
    raw2.prepare(`UPDATE events SET body = '{"type":"notice"}' WHERE seq = 1`).run();
    raw2.prepare(`UPDATE meta SET v = '9' WHERE k = 'schema'`).run();
    raw2.close();
    expect(() => new AssistantStore(path)).toThrow(/has schema 9/);
  });

  it('a stored event that breaks the contract is refused on the way out', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fb-as-store-'));
    const path = join(dir, 'assistant.db');
    const s = new AssistantStore(path);
    made(s);
    s.append('c1', [notice('c1')], T0);
    s.close();
    const raw = new Database(path);
    raw.prepare(`UPDATE events SET body = '{"type":"notice"}' WHERE seq = 1`).run();
    raw.close();
    const again = new AssistantStore(path);
    expect(() => again.events('c1', 0, 10)).toThrow(/an event of conversation c1/);
    again.close();
  });

  it('keeps answers by person and key, and lists the conversations left running', () => {
    const s = new AssistantStore(':memory:');
    made(s);
    made(s, 'c2');
    s.append('c2', [notice('c2')], T0, { state: 'running', turn: 't1' });
    expect(s.running().map((c) => c.id)).toEqual(['c2']);
    expect(s.recall('assaf', 'k')).toBeUndefined();
    s.remember('assaf', 'k', 'sha256:a', '{"ok":true}');
    expect(s.recall('assaf', 'k')).toEqual({ fingerprint: 'sha256:a', answer: '{"ok":true}' });
    expect(s.recall('dana', 'k')).toBeUndefined();
    expect(s.atomically(() => 7)).toBe(7);
    s.delete('c2');
    expect(s.conversation('c2')).toBeUndefined();
    expect(s.events('c2', 0, 10)).toEqual([]);
    expect(() => {
      s.ping();
    }).not.toThrow();
  });
});
