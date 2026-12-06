/** How a run's end reads, the same for the run view and its review (RV6). */
import type { RunState } from '@flowbench/schema/runs';

/**
 * The run's state from the result its workflow ended with (an End's `result`: success, failure or
 * cancelled): a cancelled end is the author's own stop, shown as
 * cancelled, never as a failure; a failure is failed; anything else is done.
 */
export function endState(result: string): Extract<RunState, 'done' | 'failed' | 'cancelled'> {
  if (/cancel/i.test(result)) return 'cancelled';
  return /fail/i.test(result) ? 'failed' : 'done';
}
