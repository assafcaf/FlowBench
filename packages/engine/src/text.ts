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

/** A span in plain words: "4 s", "2 min 5 s", "1 h 3 min". */
export function span(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${String(s)} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${String(m)} min ${String(s % 60)} s` : `${String(m)} min`;
  return m % 60 ? `${String(Math.floor(m / 60))} h ${String(m % 60)} min` : `${String(Math.floor(m / 60))} h`;
}

/** "no tool calls", "1 tool call", "5 tool calls". */
export const calls = (n: number): string => (n === 0 ? 'no tool calls' : n === 1 ? '1 tool call' : `${String(n)} tool calls`);

/** A reply short enough to quote inline (one line); a longer one follows as its own block. */
const INLINE_REPLY = 200;

/**
 * Why a turn that answered halts without its outputs (QA P12-1): the facts its log holds, and only
 * those. How long the turn took and how many tools it called, what it did not write, and its reply
 * as written. No guess at a cause and no harness named: the agent's words and its stderr speak.
 */
export function endedWithout(who: string, missing: string, facts: { ms?: number; tools: number } | undefined, reply: string): string {
  const did = facts ? ` its turn${facts.ms !== undefined ? ` after ${span(facts.ms)}` : ''} with ${calls(facts.tools)} and` : '';
  const head = `${who} ended${did} without writing ${missing}.`;
  if (!reply) return `${head} It wrote no reply.`;
  if (!reply.includes('\n') && reply.length <= INLINE_REPLY) return `${head} Its reply: “${reply}”`;
  return `${head}\n\n${reply}`;
}

/** A token count in words, with thousands marked: "1,204,000" (ADR-0069). */
export const tokenWords = (n: number): string => n.toLocaleString('en-US');
