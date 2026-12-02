/**
 * How the workers read a failure (standard R6). Node's own APIs throw `Error`s, but a `catch`
 * receives `unknown`: these turn any thrown value into an `Error` that keeps its words, and say
 * which file-system failure means only "not there".
 */

/** A thrown value as an `Error`: the same `Error`, or a new one with the value's words. */
export function asError(e: unknown): Error {
  return e instanceof Error ? e : new Error(`A value that is not an Error was thrown: ${String(e)}`);
}

/** Whether a file-system failure means only "not there" (the one failure that is an answer, not a fault). */
export function absent(e: unknown): boolean {
  return e instanceof Error && 'code' in e && (e.code === 'ENOENT' || e.code === 'ENOTDIR');
}

/** What `read` gives back, or undefined when what it reads is not there. Any other failure is thrown. */
export function unlessAbsent<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch (e) {
    if (absent(e)) return undefined;
    throw asError(e);
  }
}

/** A step that may throw, as a promise: its value, or its failure as an `Error`. */
export function settle<T>(f: () => T): Promise<T> {
  try {
    return Promise.resolve(f());
  } catch (e) {
    return Promise.reject(asError(e));
  }
}
