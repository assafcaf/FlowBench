/**
 * QA P16-1 (ADR-0055 item 5): while an update waits to be applied, FlowBench shows everything but
 * starts no new work. One quiet line says so, from the Gateway's /readyz `pending`, read when the
 * app opens and every minute after. Nothing shows when the Gateway can't be reached: that is said
 * where a call fails, not here.
 */
import { useEffect, useState } from 'react';
import { HEALTH_PATHS, Readiness, readAnswer } from '@flowbench/contracts';

const DOOR = '/__flowbench/gateway';
/** How often the line is read again. */
export const PENDING_POLL_MS = 60_000;

/** The line to show, from what the Gateway's /readyz answered; undefined when nothing waits or the answer can't be read. */
export function pendingOf(json: unknown): string | undefined {
  const r = readAnswer(Readiness, json);
  return r.ok ? r.value.pending : undefined;
}

/** Asks the Gateway once: the line to show, or undefined. */
export async function readPending(fetchFn: typeof fetch = fetch): Promise<string | undefined> {
  try {
    const r = await fetchFn(`${DOOR}${HEALTH_PATHS.ready}`, { headers: { 'flowbench-client': 'web' } });
    return pendingOf(await r.json());
  } catch {
    return undefined;
  }
}

export function UpdateBanner() {
  const [line, setLine] = useState<string | undefined>();
  useEffect(() => {
    let live = true;
    const read = (): void => {
      void readPending().then((l) => {
        if (live) setLine(l);
      });
    };
    read();
    const t = setInterval(read, PENDING_POLL_MS);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, []);
  if (line === undefined) return null;
  return (
    <div className="fb-update" role="status">
      {line}
    </div>
  );
}
