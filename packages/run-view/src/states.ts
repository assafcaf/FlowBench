/**
 * The one table of states (ADR-0051, runs (r)): every status the engine's fold gives an instance,
 * as the run page shows it. A step row, an agent's lane and whether it needs the person are read
 * from this table only, so no two places can disagree. A halt needs the person: it is never shown
 * as failed (failed is a script or check that ended failing, or a try whose worker failed and that
 * the person has since retried).
 */
import type { Status } from '@flowbench/engine';
import type { Lane, StepStatus } from '@flowbench/schema/runs';

export interface Shown {
  /** The step row's status; undefined: not started. */
  step: StepStatus | undefined;
  /** Its agent's current lane, while the run is live; undefined: it has none. */
  lane: Lane['state'] | undefined;
  /** It waits on the person (a gate, a question, a halt), while the run is live. */
  needsYou: boolean;
}

export const SHOWN: Readonly<Record<Status, Shown>> = {
  pending: { step: undefined, lane: undefined, needsYou: false },
  ready: { step: 'start', lane: 'running', needsYou: false },
  'waiting-slot': { step: 'start', lane: 'running', needsYou: false },
  working: { step: 'start', lane: 'running', needsYou: false },
  stopped: { step: 'start', lane: 'running', needsYou: false },
  'waiting-person': { step: 'start', lane: 'waiting', needsYou: true },
  halted: { step: 'blocked', lane: 'waiting', needsYou: true },
  done: { step: 'done', lane: 'done', needsYou: false },
  skipped: { step: 'skip', lane: 'done', needsYou: false },
  // join: first stopped it after it began; it ran, but its result is not wanted (V13)
  cancelled: { step: 'skip', lane: 'done', needsYou: false },
};
