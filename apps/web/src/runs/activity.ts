/**
 * What runs inside a block, in words (docs/runs-activity.md). Pure: the selected block's
 * Activity list, the tile badge and the header facts read these.
 */
import type { Lane, StepRow, Tally } from './api';
import { between, duration } from './words';

/** A running lane with no sign of life for this long reads "quiet 4 min" (a heartbeat, not a spinner). */
export const QUIET_MS = 2 * 60_000;

/** The lanes of one block: its own key, its items (`<key>.<n>`) and its checks (`<key>.<name>`). Nested workflows show theirs in their own block. */
export const lanesOf = (lanes: Lane[] | undefined, own: string): Lane[] => (lanes ?? []).filter((l) => l.key === own || l.key.startsWith(`${own}.`));

/** "2 failed · 128 passed · 3 skipped" (failures first, words not colours), or "128 tests" when the kinds are unknown. */
export function tallyWords(t: Tally): string {
  const parts: string[] = [];
  if (t.failed) parts.push(`${t.failed} failed`);
  if (t.passed !== undefined) parts.push(`${t.passed} passed`);
  if (t.skipped) parts.push(`${t.skipped} skipped`);
  if (!parts.length || (t.passed === undefined && !t.failed)) return `${t.done}${t.total ? ` of ${t.total}` : ''} ${t.unit}`;
  return t.total && t.total > t.done ? `${parts.join(' · ')} · ${t.total - t.done} to go` : parts.join(' · ');
}

/** The tile badge for a tally: "128/400" with a total, else "128 tests". */
export const tallyBadge = (t: Tally): string => (t.total ? `${t.done}/${t.total}` : `${t.done} ${t.unit}`);

/** "running 3 min", "quiet 4 min" (no sign of life lately), or how long it took. */
export function laneTime(l: Lane, now: number): { text: string; quiet?: true } {
  if (!l.startedAt) return { text: '' };
  if (l.state === 'running') {
    const seen = l.seenAt ? Date.parse(l.seenAt) : Date.parse(l.startedAt);
    if (now - seen > QUIET_MS) return { text: `quiet ${duration(now - seen)}`, quiet: true };
    return { text: between(l.startedAt, undefined, now) };
  }
  return { text: l.endedAt ? between(l.startedAt, l.endedAt, now) : '' };
}

/** "3 running · 5 done · 1 failed" over a block's lanes (only the parts that are there). */
export function laneCounts(lanes: Lane[]): string {
  const n = (s: Lane['state']) => lanes.filter((l) => l.state === s).length;
  return [
    [n('running'), 'running'],
    [n('done'), 'done'],
    [n('failed'), 'failed'],
  ]
    .filter(([k]) => k)
    .map(([k, w]) => `${k} ${w}`)
    .join(' · ');
}

/** The lane's line under its name: what it does now while running, else what it reported. */
export const laneSays = (l: Lane): string | undefined => (l.state === 'running' ? l.now : l.result);

/** Item rows of a block that no lane covers yet (not dispatched, or seen before lanes existed). */
export const uncovered = (items: StepRow[], lanes: Lane[]): StepRow[] => items.filter((r) => !lanes.some((l) => l.key === r.key));

/** The tile badge from a block's lanes: a tally, else "3 running" when several work at once. */
export function activityBadge(lanes: Lane[]): string | undefined {
  const t = [...lanes].reverse().find((l) => l.tally)?.tally;
  if (t) return tallyBadge(t);
  const running = lanes.filter((l) => l.state === 'running').length;
  return running > 1 ? `${running} running` : undefined;
}
