/** Facts read from the mock agent's own record: what really happened, whatever the app shows. */
import type { MockRecord } from './agent.js';

interface Timed extends MockRecord {
  at?: string;
}

/**
 * The most agent turns that were in flight at once, among sessions whose first prompt matches
 * `first`. A turn runs from its prompt to its write (or to the session's next prompt); concurrency is
 * counted by these turns, never by step rows (a row may say "started" while it waits for a place).
 */
export function maxConcurrentTurns(records: readonly MockRecord[], first: RegExp): number {
  const firstOf = new Map<string, string>();
  const spans: { from: number; to: number }[] = [];
  const open = new Map<string, number>();
  for (const r of records as readonly Timed[]) {
    const at = r.at === undefined ? Number.NaN : Date.parse(r.at);
    if (Number.isNaN(at)) continue;
    if (r.kind === 'prompt') {
      if (!firstOf.has(r.sessionId)) firstOf.set(r.sessionId, r.prompt ?? '');
      if (!first.test(firstOf.get(r.sessionId) ?? '')) continue;
      const was = open.get(r.sessionId);
      if (was !== undefined) spans.push({ from: was, to: at });
      open.set(r.sessionId, at);
    } else if (r.kind === 'wrote' || r.kind === 'cancelled') {
      const was = open.get(r.sessionId);
      if (was !== undefined) spans.push({ from: was, to: at });
      open.delete(r.sessionId);
    }
  }
  const edges = spans.flatMap((sp) => [{ t: sp.from, d: 1 }, { t: sp.to, d: -1 }]).sort((a, b) => a.t - b.t || a.d - b.d);
  let now = 0;
  let most = 0;
  for (const e of edges) {
    now += e.d;
    most = Math.max(most, now);
  }
  return most;
}
