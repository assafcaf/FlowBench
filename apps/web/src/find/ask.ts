/**
 * Find's "Ask the assistant" (docs/search.md) on the Assistant service, through the door: one
 * conversation of the `find` profile (its instructions say: no tools, no files, JSON only), one turn
 * over the candidates the words already found, read to its end, then forgotten. The ranking is
 * core's; the agent only reorders and explains, and `parseRerank` drops any pick that is not a
 * candidate. Nothing is kept in the browser.
 */
import { parseRerank, rerankPrompt, type Digest, type RerankResult } from '@flowbench/core';
import type { AssistantEvent } from '@flowbench/contracts';
import type { AssistantClient } from '@flowbench/gateway-client';
import { assistant, value } from '../runs/talks';

/** The profile a search's turn is; the Assistant's configuration says what it gets (ADR-0029). */
export const FIND_PROFILE = 'find';

export type FindPort = Pick<AssistantClient, 'profiles' | 'create' | 'send' | 'stream' | 'answer' | 'remove'>;

/** Whether the Assistant has the `find` profile (else Find shows no "Ask"). */
export async function canAsk(port: FindPort = assistant()): Promise<boolean> {
  const p = await port.profiles();
  return p.ok && p.value.profiles.some((x) => x.name === FIND_PROFILE);
}

const newKey = (): string => crypto.randomUUID();

/**
 * What the turn said and how it ended, from its events. The agent should ask nothing; a question
 * is declined (it would wait on nobody), and its turn goes on without it.
 */
export function turnReader(turn: string): { take: (e: AssistantEvent) => { question?: string; ended?: { ok: true; text: string; agent?: string } | { ok: false; error: string } } } {
  let text = '';
  return {
    take: (e) => {
      if (e.turn !== turn) return {};
      if (e.type === 'text' && !e.thought && e.parent === undefined) text += e.text;
      if (e.type === 'question') return { question: e.question };
      if (e.type === 'turn.ended')
        return { ended: e.outcome === 'done' ? { ok: true, text, ...(e.agent !== undefined ? { agent: e.agent } : {}) } : { ok: false, error: e.error ?? (e.outcome === 'stopped' ? 'The search was stopped.' : 'The agent could not answer.') } };
      return {};
    },
  };
}

/** The agent's picks among `candidates` for `query`, and its name; the conversation is removed after. */
export async function askAgent(query: string, candidates: Digest[], signal: AbortSignal, port: FindPort = assistant()): Promise<RerankResult & { agent?: string }> {
  const c = await value(port.create(newKey(), { profile: FIND_PROFILE, title: 'Find a workflow' }));
  const stop = new AbortController();
  const onAbort = (): void => stop.abort();
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    const t = await value(port.send(newKey(), c.id, { text: rerankPrompt(query, candidates), mode: 'ask' }));
    const read = turnReader(t.turn);
    const it = port.stream(c.id, 0, stop.signal);
    for (;;) {
      const n = await it.next();
      if (n.done === true) {
        if (signal.aborted) throw new Error('The search was stopped.');
        await value(Promise.resolve(n.value));
        throw new Error('The Assistant stopped answering before the search ended.');
      }
      if (n.value.kind !== 'event') continue;
      const got = read.take(n.value.event);
      if (got.question !== undefined) await value(port.answer(newKey(), c.id, { question: got.question, option: null }));
      if (got.ended !== undefined) {
        if (!got.ended.ok) throw new Error(got.ended.error);
        return { ...parseRerank(got.ended.text, candidates.map((d) => d.key)), ...(got.ended.agent !== undefined ? { agent: got.ended.agent } : {}) };
      }
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
    stop.abort();
    // the conversation was only the means: forget it (a turn still running ends with the stream; a failed removal leaves it in the person's list)
    await port.remove(newKey(), c.id).catch(() => undefined);
  }
}
