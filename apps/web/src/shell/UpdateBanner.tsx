/**
 * QA P16-1 (ADR-0055 item 5): while an update waits to be applied, FlowBench shows everything but
 * starts no new work. One quiet line says so, from the one read in pending.ts.
 */
import { usePending } from './pending';

export { PENDING_POLL_MS, pendingOf, readPending } from './pending';

export function UpdateBanner() {
  const line = usePending();
  if (line === undefined) return null;
  return (
    <div className="fb-update" role="status">
      {line}
    </div>
  );
}
