/** Engineering standard R3 and R6: a value the compiler's own rules guarantee is checked, never assumed. */

/**
 * Something the compiler's own rules say cannot happen did: a value that validation or the model
 * guarantees is missing. It is a bug in the compiler, reported loudly with what was missing.
 */
export class CompilerFault extends Error {
  constructor(message: string) {
    super(`Compiler fault: ${message}`);
    this.name = 'CompilerFault';
  }
}

/** `value`, which the compiler's rules guarantee is present; else a CompilerFault naming `what`. */
export function must<T>(value: T, what: string): NonNullable<T> {
  if (value === undefined || value === null) throw new CompilerFault(`${what} is missing.`);
  return value;
}
