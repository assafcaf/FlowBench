/**
 * The busy flag and error line every server action in a dialog or card keeps: `run` marks it busy,
 * calls the server, and shows the server's own words (or `fallback`) when the call fails.
 */
import { useCallback, useState } from 'react';
import { errorText } from './http';

export interface ServerAction {
  busy: boolean;
  err: string | undefined;
  setErr: (err: string | undefined) => void;
  /** Runs `fn`; on a failure sets `err` and calls `onError`. Resolves with whether it worked. Busy until it settles. */
  run: (fn: () => Promise<unknown>, fallback: string, onError?: (e: unknown) => void) => Promise<boolean>;
}

export function useServerAction(): ServerAction {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | undefined>();
  const run = useCallback(async (fn: () => Promise<unknown>, fallback: string, onError?: (e: unknown) => void) => {
    setBusy(true);
    try {
      await fn();
      return true;
    } catch (e) {
      setErr(errorText(e, fallback));
      onError?.(e);
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, err, setErr, run };
}
