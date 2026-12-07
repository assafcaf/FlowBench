/**
 * QA P16-1, P16-3 (ADR-0055 amendment 2): whether an update waits to be applied, from the one read
 * of the Gateway's /readyz `pending`, made when the app opens and every minute after. The banner
 * shows it; every button that starts or changes work reads it too, and says the same line instead
 * of failing on click. Nothing waits when the Gateway can't be reached: that is said where a call
 * fails, not here.
 */
import { useEffect } from 'react';
import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';
import { HEALTH_PATHS, Readiness, readAnswer } from '@flowbench/contracts';

const DOOR = '/__flowbench/gateway';
/** How often the line is read again. */
export const PENDING_POLL_MS = 60_000;

/** The line to show, from what the Gateway's /readyz answered; undefined when nothing waits or the answer can't be read. */
export function pendingOf(json: unknown): string | undefined {
  const r = readAnswer(Readiness, json);
  return r.ok ? r.value.pending : undefined;
}

/** Asks the Gateway once: the line, or undefined. */
export async function readPending(fetchFn: typeof fetch = fetch): Promise<string | undefined> {
  try {
    const r = await fetchFn(`${DOOR}${HEALTH_PATHS.ready}`, { headers: { 'flowbench-client': 'web' } });
    return pendingOf(await r.json());
  } catch {
    return undefined;
  }
}

/** The one place the answer is kept. */
export const pending = createStore<{ line: string | undefined }>(() => ({ line: undefined }));

let watchers = 0;
let timer: ReturnType<typeof setInterval> | undefined;

/** Reads now and every minute while anything watches; one read for the whole app. Returns the stop. */
export function watchPending(read: () => Promise<string | undefined> = readPending): () => void {
  watchers += 1;
  if (watchers === 1) {
    const once = (): void => {
      void read().then((line) => {
        if (watchers > 0) pending.setState({ line });
      });
    };
    once();
    timer = setInterval(once, PENDING_POLL_MS);
  }
  return () => {
    watchers -= 1;
    if (watchers === 0 && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

/** The line while an update waits, else undefined; keeps the one read going while mounted. */
export function usePending(): string | undefined {
  useEffect(() => watchPending(), []);
  return useStore(pending, (s) => s.line);
}
