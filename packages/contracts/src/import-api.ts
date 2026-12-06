/**
 * An imported run's part as the engine takes it (`engine-api/1.1`, ES27): the `import/0` part the
 * Gateway proved, with who imports it, as the Gateway names them.
 */
import { z } from 'zod';
import { Actor, check, fail, type Result } from './envelope.js';
import { ImportPart, ImportedEventBody, type ImportedEvent } from './imported.js';

/** `POST /v1/runs/import` on the engine. */
export const EngineImport = z.strictObject({ by: Actor, part: ImportPart }).meta({ direction: 'command' });
export type EngineImport = z.infer<typeof EngineImport>;

const Place = z.strictObject({ seq: z.number().int().positive(), at: z.iso.datetime({ offset: true }) });

/** One stored line of an imported run, proven alone (a page of it, not the whole log). */
export function checkImportedLine(line: unknown): Result<ImportedEvent> {
  if (typeof line !== 'object' || line === null) return fail('invalid', 'An imported line is an object.');
  const { seq, at, ...body } = line as Record<string, unknown>;
  const place = check(Place, { seq, at });
  if (!place.ok) return place;
  const b = check(ImportedEventBody, body);
  return b.ok ? { ok: true, value: { ...b.value, ...place.value } } : b;
}
