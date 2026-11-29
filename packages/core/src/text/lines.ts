import type { LineOrigin, Origin } from '@flowbench/schema';
import { sha256Hex } from './hash.js';

export function sameOrigin(a: Origin, b: Origin): boolean {
  return a.kind === b.kind && a.id === b.id && a.workflow === b.workflow && a.field === b.field;
}

/** Stable text key of an origin (for sets and sorting). */
export function originKey(o: Origin): string {
  return [o.kind, o.workflow ?? '', o.id, o.field ?? ''].join('\u0000');
}

export interface WrittenText {
  /** LF line endings; ends with exactly one newline (empty file = ""). */
  content: string;
  /** Sorted, non-overlapping ranges covering every line; adjacent equal origins merged. */
  lines: LineOrigin[];
  /** Distinct origins, in first-use order. */
  sources: Origin[];
  sha256: string;
}

/**
 * Builds a text file line by line, tagging every line with the Origin it came from.
 *
 * `add(text, origin)` splits `text` on newlines (CRLF normalised to LF) and adds one line per
 * part; a single trailing newline does not add an empty line, so `add("a\n")` and `add("a")`
 * both add one line, and `add("")` adds one blank line.
 */
export class LineWriter {
  private readonly out: Array<{ text: string; origin: Origin }> = [];

  add(text: string, origin: Origin): this {
    const parts = text.replace(/\r\n?/g, '\n').split('\n');
    if (parts.length > 1 && parts[parts.length - 1] === '') parts.pop();
    for (const p of parts) this.out.push({ text: p, origin: { ...origin } });
    return this;
  }

  /** One empty line. */
  blank(origin: Origin): this {
    return this.add('', origin);
  }

  /** Append another writer's lines (with their origins). */
  append(other: LineWriter): this {
    for (const l of other.out) this.out.push(l);
    return this;
  }

  get lineCount(): number {
    return this.out.length;
  }

  finish(): WrittenText {
    const content = this.out.length ? this.out.map((l) => l.text).join('\n') + '\n' : '';
    const lines: LineOrigin[] = [];
    const sources: Origin[] = [];
    this.out.forEach((l, i) => {
      const n = i + 1;
      const last = lines[lines.length - 1];
      if (last && last.to === n - 1 && sameOrigin(last.origin, l.origin)) last.to = n;
      else lines.push({ from: n, to: n, origin: l.origin });
      if (!sources.some((s) => sameOrigin(s, l.origin))) sources.push(l.origin);
    });
    return { content, lines, sources, sha256: sha256Hex(content) };
  }
}

/** Number of lines in a content string as LineWriter counts them. */
export function countLines(content: string): number {
  if (content === '') return 0;
  return content.replace(/\n$/, '').split('\n').length;
}

/** True when `lines` covers 1..countLines(content) exactly, sorted and without overlap. */
export function coversAllLines(content: string, lines: LineOrigin[]): boolean {
  let next = 1;
  for (const r of lines) {
    if (r.from !== next || r.to < r.from) return false;
    next = r.to + 1;
  }
  return next === countLines(content) + 1;
}
