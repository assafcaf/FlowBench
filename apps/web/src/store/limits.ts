/** An agent's or a step's limits (`maxTurns`, and ADR-0069's `maxTokens`). */

/** A limit set or cleared, keeping the other one; no limits left drops the field. */
export function setLimit(e: { limits?: { maxTurns?: number; maxTokens?: number } }, key: 'maxTurns' | 'maxTokens', v: number | undefined): void {
  const next = { ...e.limits };
  if (v) next[key] = v;
  else delete next[key];
  if (Object.keys(next).length) e.limits = next;
  else delete e.limits;
}
