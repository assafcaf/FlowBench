/** Plain text rules the engine applies to what it reads (pure). */
import { PLACEHOLDER } from '@flowbench/contracts';
import { EngineFault } from './fault.js';

/** What the placeholders of one field stand for where it is filled (the run plan contract lists which a field may hold). */
export interface Fill {
  run: string;
  item?: number;
  line?: string;
  copy?: string;
  attempt?: number;
  params?: Readonly<Record<string, string>>;
  /** Params left as written (`{param:<name>}`): secrets, which the worker fills (finding F22). */
  keep?: ReadonlySet<string>;
}

/**
 * The one expander (finding F13). Every placeholder the contract lets the field hold is filled; a
 * `{param:x}` nobody set is left out (assumption E17: the brief marks it optional, E16 halts the
 * step before a required one is missing). `{n}` is the gather worker's. A placeholder with no
 * value here is one the proven plan cannot hold in this field: a fault, never a guess.
 */
export function expand(t: string, v: Fill): string {
  return t.replace(PLACEHOLDER, (whole, name: string) => {
    if (name === 'n') return whole;
    if (name.startsWith('param:')) {
      const p = name.slice('param:'.length);
      return v.keep?.has(p) ? whole : (v.params?.[p] ?? '');
    }
    const value = name === 'run' ? v.run : name === 'item' ? v.item : name === 'line' ? v.line : name === 'copy' ? v.copy : v.attempt;
    if (value === undefined) throw new EngineFault(v.run, `${whole} has no value where it is filled ("${t.slice(0, 80)}").`);
    return String(value);
  });
}

/**
 * Whether a message ends by asking the person something: its last paragraph ends with "?", or it
 * ends with a list of choices under a line that does.
 */
export function endsWithQuestion(text: string | undefined): boolean {
  const blocks = (text ?? '').trim().split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
  const last = blocks.at(-1);
  if (!last) return false;
  const q = (l: string | undefined) => !!l && /\?$/.test(l.trim().replace(/[*_`)\]"'”’]+$/, ''));
  const lines = last.split(/\r?\n/);
  if (q(lines.at(-1))) return true;
  const isItem = (l: string) => /^\s*([-*•]|\d+[.)]|[A-Za-z][.)])\s+/.test(l);
  if (lines.every(isItem)) return q(blocks.at(-2)?.split(/\r?\n/).at(-1));
  const head = lines.findIndex(isItem);
  return head > 0 && lines.slice(head).every((l) => isItem(l) || /^\s{2,}\S/.test(l)) && q(lines[head - 1]);
}

/** Whether a turn asks the person something: it ends with a question, or one of its last paragraphs holds one. */
export function asksSomething(text: string | undefined): boolean {
  if (endsWithQuestion(text)) return true;
  const blocks = (text ?? '').trim().split(/\n\s*\n/).slice(-3);
  return blocks.some((b) => b.split(/\r?\n/).some((l) => /\?[*_`)\]"'”’]*(\s|$)/.test(l.trim())));
}

/** Why a turn that ended on its own did not end its work (ACP stop reasons other than end_turn). */
export const STOP_WORDS: Record<string, string> = {
  refusal: 'declined to go on',
  max_tokens: 'ran out of room for its answer',
  max_turn_requests: 'reached its limit of turns',
};

/** The last few meaningful lines of a script's output. */
export const lastLines = (t: string, n = 3): string =>
  t
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-n)
    .join(' ')
    .slice(0, 400);

export const times = (n: number): string => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);
