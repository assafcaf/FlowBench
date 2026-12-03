/**
 * An imported log, cut into the parts the import route takes (CONV7): each at most the body bound,
 * in order, the last one marked. Part 1 starts with `RunImported`.
 */
import { GATEWAY_LIMITS, fail, ok, type ImportPart, type ImportedEventBody, type Result } from '@flowbench/contracts';

const bytes = (v: unknown): number => new TextEncoder().encode(JSON.stringify(v)).length;

export function importParts(runId: string, events: readonly ImportedEventBody[], maxBytes: number = GATEWAY_LIMITS.bodyBytes): Result<ImportPart[]> {
  const parts: ImportPart[] = [];
  let cur: ImportedEventBody[] = [];
  let from = 1;
  const part = (evs: ImportedEventBody[], start: number, last: boolean): ImportPart => ({ runId, from: start, events: evs, last });
  for (const [i, e] of events.entries()) {
    if (bytes(part([e], i + 1, false)) > maxBytes) return fail('invalid', `${runId}: event ${String(i + 1)} (${e.type}) is larger than one request (${String(maxBytes)} bytes).`);
    if (cur.length && bytes(part([...cur, e], from, false)) > maxBytes) {
      parts.push(part(cur, from, false));
      cur = [];
      from = i + 1;
    }
    cur.push(e);
  }
  if (cur.length) parts.push(part(cur, from, true));
  return ok(parts);
}
