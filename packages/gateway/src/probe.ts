/**
 * A service the Gateway relies on, as one of its readiness checks (ADR-0055): the service is
 * ready, and it speaks the major of each contract the Gateway reads from it. The contracts are
 * compared on every check, so a service updated to another major (or one older than the Gateway
 * needs) is named in plain words, with which side to restart, on /readyz and wherever it shows.
 */
import { HEALTH_PATHS, Readiness, compatibility, partTitle, readAnswer, type Probe } from '@flowbench/contracts';

export async function probeService(name: string, url: string, wants: readonly string[]): Promise<Probe> {
  const who = partTitle(name);
  let res: Response;
  try {
    res = await fetch(`${url}${HEALTH_PATHS.ready}`);
  } catch (e) {
    return { name, ok: false, reason: `${who} at ${url} does not answer: ${e instanceof Error ? e.message : String(e)}` };
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    body = undefined;
  }
  const r = readAnswer(Readiness, body);
  // a service from before ADR-0055 names no contracts: its hello is still checked at the Gateway's start
  const speaks = r.ok ? r.value.contracts : undefined;
  for (const want of speaks === undefined ? [] : wants) {
    const c = compatibility('gateway', want, name, speaks ?? []);
    if (!c.ok) return { name, ok: false, reason: c.error.message };
  }
  return res.ok ? { name, ok: true } : { name, ok: false, reason: `${who} at ${url} is not ready (HTTP ${String(res.status)}).` };
}
