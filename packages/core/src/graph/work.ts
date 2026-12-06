/**
 * What a workflow does, as runs see it (QA P13-1): whether it has work between its Trigger and its
 * End, and whether it is started from outside (a Trigger that is not `called`). Validate (F31, F34)
 * and the compile model (which started workflows are entries) ask the same two questions here.
 */
import type { Step } from '@flowbench/schema';

/** A workflow with a step between its Trigger and its End. */
export const hasWork = (g: { steps: readonly Step[] }): boolean => g.steps.some((s) => s.kind !== 'trigger' && s.kind !== 'end');
/** A workflow a person (or a schedule or event) starts: a Trigger that is not `called`. */
export const isStarted = (g: { steps: readonly Step[] }): boolean => g.steps.some((s) => s.kind === 'trigger' && s.on !== 'called');
