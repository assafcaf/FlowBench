/** Engineering standard R5, R6: what the run view refuses, by name, and the bounds it keeps. */

/**
 * Why the fold refused an event:
 * - `invalid`: the line breaks the event contract (`checkEvent`), or RunStarted's plan breaks the plan contract;
 * - `gap`: a seq was skipped; `repeat`: a seq came again or went back;
 * - `unplaceable`: the engine's own fold cannot place the event (an unknown instance, an answer given twice, …);
 * - `bound`: a list the view keeps reached its bound (`VIEW_LIMITS`);
 * - `broken`: an earlier fault left the fold unusable.
 */
export type RunViewFaultCode = 'invalid' | 'gap' | 'repeat' | 'unplaceable' | 'bound' | 'broken';

export class RunViewFault extends Error {
  constructor(
    readonly code: RunViewFaultCode,
    message: string,
  ) {
    super(`Run view: ${message}`);
    this.name = 'RunViewFault';
  }
}

/**
 * Bounds of what one fold keeps (rule R5; assumptions V1–V7 in docs/assumptions.md). Reaching one is
 * a `bound` fault naming it, never a silent stop or a dropped line.
 */
export const VIEW_LIMITS = {
  /** Events folded into one view (V1). */
  events: 500_000,
  /** Transcript lines (V2), after consecutive text is merged. */
  lines: 50_000,
  /** Lanes: one per try of a step that runs an agent or a script (V3). */
  lanes: 5_000,
  /** Needs items, open and answered (V4). */
  items: 5_000,
  /** Scopes and instances the view remembers by id (V5). */
  places: 100_000,
  /** Passes of copies blocks, all blocks together (V6). */
  passes: 10_000,
  /** Turns counted per lane (V7). */
  turns: 1_000,
} as const;

export type ViewLimits = { -readonly [K in keyof typeof VIEW_LIMITS]: number };
export const LIMIT_NAMES = ['events', 'lines', 'lanes', 'items', 'places', 'passes', 'turns'] as const satisfies ReadonlyArray<keyof ViewLimits>;

/** One more entry in a list of `size`, or a `bound` fault naming the list. */
export function room(size: number, limit: number, what: string): void {
  if (size >= limit) throw new RunViewFault('bound', `${what} reached its bound of ${String(limit)}.`);
}

/** A value the proven plan or the fold guarantees: present, or an `unplaceable` fault naming what was missing. */
export function need<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new RunViewFault('unplaceable', `${what} is missing.`);
  return value;
}
