/** The plain words the engine writes into a halt's why (QA P12-1): facts only. */
import { describe, expect, it } from 'vitest';
import { endedWithout, span } from '../src/text.js';

describe('why a turn that answered halts without its outputs', () => {
  it('quotes a short one-line reply inline, as the turn wrote it', () => {
    expect(endedWithout('writer', 'write-out.md', { ms: 4_200, tools: 0 }, 'pi v1.8.0 ---')).toBe('writer ended its turn after 4 s with no tool calls and without writing write-out.md. Its reply: “pi v1.8.0 ---”');
  });

  it('puts a longer reply under the line, and says when there was none', () => {
    expect(endedWithout('writer', 'a.md', { ms: 125_000, tools: 1 }, 'one\ntwo')).toBe('writer ended its turn after 2 min 5 s with 1 tool call and without writing a.md.\n\none\ntwo');
    expect(endedWithout('writer', 'a.md', { tools: 7 }, '')).toBe('writer ended its turn with 7 tool calls and without writing a.md. It wrote no reply.');
  });

  it('a log that holds no facts of the turn says only what is missing', () => {
    expect(endedWithout('writer', 'a.md, b.md', undefined, 'x'.repeat(201))).toBe(`writer ended without writing a.md, b.md.\n\n${'x'.repeat(201)}`);
  });

  it('names a span in plain words', () => {
    expect([span(0), span(59_400), span(60_000), span(3_600_000), span(3_780_000)]).toEqual(['0 s', '59 s', '1 min', '1 h', '1 h 3 min']);
  });
});
