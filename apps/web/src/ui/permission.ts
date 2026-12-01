/**
 * The one rule for a permission question's buttons (ACP options: allow_once, allow_always,
 * reject_once, reject_always): the first option that allows is the primary, and no other is.
 * Pure, so the run's "needs you" model and the Assistant's prompt share it.
 */
export const primaryOption = (options: ReadonlyArray<{ kind?: string }>): number => options.findIndex((o) => !!o.kind?.startsWith('allow'));
