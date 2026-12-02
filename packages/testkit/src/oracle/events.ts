/**
 * The engine's events, read through the contract itself (`checkEvent`, packages/contracts): one
 * definition of every event's shape, so the oracle can never drift from what the engine must write.
 * The oracle still reads the events in its own way (invariants.ts), never the engine's state.
 */
import { checkEvent, type EngineEvent } from '@flowbench/contracts';

export type Ev = EngineEvent;

/** What is wrong with one log line, in the contract's words (empty when it holds to the contract). */
export function shapeProblems(e: unknown): string[] {
  const r = checkEvent(e);
  return r.ok ? [] : [r.error.message];
}

/** The line as a contract event, or undefined when it is not one. */
export function asEvent(e: unknown): EngineEvent | undefined {
  const r = checkEvent(e);
  return r.ok ? r.value : undefined;
}

/** The seq a line claims, for a report about a line that is not a valid event. */
export function claimedSeq(e: unknown): number | undefined {
  if (typeof e !== 'object' || e === null || !('seq' in e)) return undefined;
  return typeof e.seq === 'number' ? e.seq : undefined;
}
