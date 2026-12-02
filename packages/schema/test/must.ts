/** Engineering standard R3 for the schema's tests and tools: a value a test relies on is checked, never assumed. */
export function must<T>(value: T, what: string): NonNullable<T> {
  if (value === undefined || value === null) throw new Error(`${what} is missing.`);
  return value;
}
