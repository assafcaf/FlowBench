import { useEffect, useState } from 'react';

/** "now", ticking every `ms` (durations and "waiting" stay true without a re-fetch). */
export function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const h = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(h);
  }, [ms]);
  return now;
}
