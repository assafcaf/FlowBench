/**
 * Settings › Live updates: which way this tab's live updates come (ADR-0050). A browser that
 * cannot run the shared worker falls back on its own; this says so, so a silent fallback is never
 * a mystery.
 */
import { useEffect, useState } from 'react';
import { liveState, watchLive, type LiveState } from '../live';

const WORDS: Record<LiveState['path'], string> = {
  shared: 'Shared by every tab of this browser.',
  leader: 'Shared by every tab, through one of them.',
  direct: 'This tab has a connection of its own.',
  starting: 'Not started yet: it starts when a page shows something live.',
};

export function LiveSettings() {
  const [s, setS] = useState<LiveState>(liveState());
  useEffect(() => watchLive(setS), []);
  return (
    <section className="x-live" aria-labelledby="fb-live-h">
      <h3 id="fb-live-h">Live updates</h3>
      <p className="x-h" data-live-path={s.path}>
        {WORDS[s.path]}
      </p>
      {s.skipped.length > 0 ? (
        <ul className="x-h" aria-label="Why not the better ways">
          {s.skipped.map((w) => (
            <li key={w}>Skipped: {w}.</li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
