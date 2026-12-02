/** Engineering standard R6: an impossible state is a named fault, never a guess. */

/** Something the engine's own rules say cannot happen did: a bug, reported loudly with what was found. */
export class EngineFault extends Error {
  constructor(
    readonly runId: string,
    message: string,
  ) {
    super(`Engine fault in run ${runId || '(not started)'}: ${message}`);
    this.name = 'EngineFault';
  }
}

/** A value the proven plan or the fold guarantees: present, or an EngineFault naming what was missing. */
export function must<T>(value: T | undefined, runId: string, what: string): T {
  if (value === undefined) throw new EngineFault(runId, `${what} is missing.`);
  return value;
}
