import { describe, expect, it } from 'vitest';
import { SSE_LINE_LIMIT, SseParser } from '../src/sse.js';

describe('SseParser (SSE-1)', () => {
  it('reads events with ids, types and joined data; comments and unknown fields are ignored', () => {
    const p = new SseParser('3');
    const out = p.push(': keep-alive\n\nid: 4\nevent: engine\ndata: {"a":1}\ndata: more\nretry: 10\nweird\n\n');
    expect(out).toEqual([{ type: 'engine', data: '{"a":1}\nmore', id: '4' }]);
    expect(p.id).toBe('4');
  });

  it('keeps an event split across chunks, and every line ending (LF, CR, CRLF, CRLF across chunks)', () => {
    const p = new SseParser();
    expect(p.push('data: on')).toEqual([]);
    expect(p.push('e\r')).toEqual([]);
    expect(p.push('\n\r\n')).toEqual([{ type: 'message', data: 'one', id: '' }]);
    expect(p.push('data:two\r\rdata: three\n\n')).toEqual([
      { type: 'message', data: 'two', id: '' },
      { type: 'message', data: 'three', id: '' },
    ]);
  });

  it('keeps the last id until another one; an id with a NUL is ignored', () => {
    const p = new SseParser();
    expect(p.push('id: 7\ndata: a\n\ndata: b\n\nid: x\0y\ndata: c\n\n').map((e) => e.id)).toEqual(['7', '7', '7']);
  });

  it('a blank line with no data sends nothing; a field with no colon is empty data', () => {
    const p = new SseParser();
    expect(p.push('event: x\n\ndata\n\n')).toEqual([{ type: 'message', data: '', id: '' }]);
  });

  it('a line past the bound is a broken stream, named', () => {
    const p = new SseParser();
    expect(() => p.push('x'.repeat(SSE_LINE_LIMIT + 1))).toThrow(/broken/);
  });
});
