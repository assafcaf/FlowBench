/**
 * Server-sent events, read as the HTML standard defines them (§9.2.6): lines end in LF, CR or
 * CRLF; a blank line ends an event; `id:` sets the last event id, `event:` the type, `data:` lines
 * join with LF; a line starting with `:` is a comment (the engine's keep-alive). Pure: text in,
 * events out, so the parser is proven without a socket. Shared by every side that reads a stream:
 * the Gateway reading its sources (ADR-0050) and the clients reading the Gateway.
 */

/** One event as the stream sent it. */
export interface SseEvent {
  /** `event:`, or `message` when none was named. */
  type: string;
  data: string;
  /** The last event id after this event (`id:` lines carry over until changed). */
  id: string;
}

/** SSE-1: a field's text bound. A line longer than this is a broken stream, not a big event. */
export const SSE_LINE_LIMIT = 4 * 1024 * 1024;

export class SseParser {
  private buffer = '';
  private data: string[] = [];
  private type = '';
  private lastId = '';
  /** A CR ended the last chunk: an LF that opens the next one belongs to it. */
  private pendingCr = false;

  constructor(lastId = '') {
    this.lastId = lastId;
  }

  /** The events completed by `chunk`, in order. Throws when one line passes SSE_LINE_LIMIT. */
  push(chunk: string): SseEvent[] {
    let text = chunk;
    if (this.pendingCr && text.startsWith('\n')) text = text.slice(1);
    this.pendingCr = false;
    this.buffer += text;
    const out: SseEvent[] = [];
    for (;;) {
      const m = /\r\n|\r|\n/.exec(this.buffer);
      if (m === null) break;
      // a lone CR at the end may be the first half of CRLF: keep it until the next chunk says
      if (m[0] === '\r' && m.index === this.buffer.length - 1) {
        this.pendingCr = true;
        const line = this.buffer.slice(0, m.index);
        this.buffer = '';
        this.line(line, out);
        break;
      }
      const line = this.buffer.slice(0, m.index);
      this.buffer = this.buffer.slice(m.index + m[0].length);
      this.line(line, out);
    }
    if (this.buffer.length > SSE_LINE_LIMIT) throw new Error(`A stream line passed ${String(SSE_LINE_LIMIT)} characters: the stream is broken.`);
    return out;
  }

  /** The id the next connection resumes from (`Last-Event-ID`). */
  get id(): string {
    return this.lastId;
  }

  private line(line: string, out: SseEvent[]): void {
    if (line === '') {
      if (this.data.length > 0) out.push({ type: this.type === '' ? 'message' : this.type, data: this.data.join('\n'), id: this.lastId });
      this.data = [];
      this.type = '';
      return;
    }
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') this.data.push(value);
    else if (field === 'event') this.type = value;
    else if (field === 'id' && !value.includes('\0')) this.lastId = value;
    // `retry` and unknown fields are ignored, as the standard says
  }
}
