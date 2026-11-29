/** Small pieces the home and the Versions pages share. */
import type { TargetId } from '@flowbench/schema';
import { TARGET_NAME } from '../targets/targets';

const MARK: Record<TargetId, string> = { claude: 'CC', codex: 'Cx', pi: 'Pi' };

/** A compile target as a small lettermark tile, its name in the tooltip and for screen readers. */
export function TargetMark({ id }: { id: TargetId }) {
  return (
    <span className={`fb-tmark is-${id}`} title={TARGET_NAME[id]} role="img" aria-label={TARGET_NAME[id]}>
      {MARK[id]}
    </span>
  );
}

/** "just now", "5 min ago", "3 h ago", "yesterday", then a date. */
export function ago(t: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 2 * 86400) return 'yesterday';
  return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** The full time, for a tooltip or a version page. */
export const when = (t: number): string => new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
