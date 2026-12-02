import { EventEmitter } from 'node:events';
import type { ServerResponse } from 'node:http';
import { ASSISTANT_LIMITS, type AssistantEvent } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { StreamHub } from '../src/stream.js';
import { reported } from './support.js';

/** A response that records what is written, with a write buffer the test sets. */
class Res extends EventEmitter {
  text = '';
  ended = false;
  destroyed = false;
  writableLength = 0;
  writeHead(): this {
    return this;
  }
  write(s: string): boolean {
    this.text += s;
    return true;
  }
  end(): void {
    this.ended = true;
    this.emit('close');
  }
  destroy(): void {
    this.destroyed = true;
  }
}
const asRes = (r: Res): ServerResponse => r as unknown as ServerResponse;
const ev = (seq: number): AssistantEvent => ({ seq, at: '2026-12-02T10:00:00.000Z', conversation: 'c1', turn: 't1', type: 'notice', text: `n${String(seq)}` });

describe('the stream hub', () => {
  it('replays the log page by page, then sends each new event once', () => {
    const log = Array.from({ length: ASSISTANT_LIMITS.page + 5 }, (_, i) => ev(i + 1));
    const hub = new StreamHub((_c, after, limit) => log.filter((e) => e.seq > after).slice(0, limit), (w, e) => reported.push({ what: w, error: e }));
    const r = new Res();
    hub.follow('c1', 2, asRes(r));
    expect(r.text.match(/^id: /gm)?.length).toBe(ASSISTANT_LIMITS.page + 3);
    hub.publish('c1', [ev(ASSISTANT_LIMITS.page + 5), ev(ASSISTANT_LIMITS.page + 6)]);
    expect(r.text.match(/^id: /gm)?.length).toBe(ASSISTANT_LIMITS.page + 4);
    hub.publish('other', [ev(1)]);
    hub.close();
  });

  it('a replay that fails is reported and the stream closed', () => {
    const errors: unknown[] = [];
    const hub = new StreamHub(() => {
      throw new Error('store down');
    }, (_w, e) => errors.push(e));
    const r = new Res();
    hub.follow('c1', 0, asRes(r));
    expect(r.destroyed).toBe(true);
    expect(errors).toHaveLength(1);
    expect(hub.count('c1')).toBe(0);
    hub.close();
  });

  it('cuts off a client too far behind; it resumes from its last id', () => {
    const hub = new StreamHub(() => [], () => undefined);
    const slow = new Res();
    const fine = new Res();
    hub.follow('c1', 0, asRes(slow));
    hub.follow('c1', 0, asRes(fine));
    expect(hub.count('c1')).toBe(2);
    slow.writableLength = ASSISTANT_LIMITS.streamBacklog * 4096 + 1;
    hub.delta({ conversation: 'c1', turn: 't1', text: 'hi', thought: false });
    expect(slow.ended).toBe(true);
    expect(fine.text).toContain('event: delta');
    expect(hub.count('c1')).toBe(1);
    hub.end('c1');
    expect(fine.ended).toBe(true);
    expect(hub.room('c1')).toBe(true);
    hub.close();
  });
});
