/**
 * The Library as the Gateway reaches it (`library/1.0`, ADR-0015; docs/library-spec.md §6): one
 * call, `handle(request)`, and its readiness, the same port as the Registry's. The composition root
 * passes the Library opened in-process today (ADR-0004); the Gateway does not depend on the Library
 * package (architecture.json).
 *
 * Every answer is proven against the Library's contract before it is passed on (R4): an answer in
 * another shape is the Library's fault, named, never a person's.
 */
import { LibraryAnswers, fail, readAnswer, type Probe, type Readiness, type RequestEnvelope, type Result } from '@flowbench/contracts';
import type { z } from 'zod';

export interface LibraryPort {
  handle(request: RequestEnvelope): Promise<Result<unknown>>;
  ready(): Promise<Result<Readiness>>;
}

function answerOf(type: string): z.ZodType | undefined {
  return Object.hasOwn(LibraryAnswers, type) ? LibraryAnswers[type as keyof typeof LibraryAnswers] : undefined;
}

/**
 * Pass a request to the Library and prove its answer by the schema of its type. A refusal travels
 * on as the Library gave it; an answer the contract does not allow is `unavailable`.
 */
export async function askLibrary(library: LibraryPort, request: RequestEnvelope): Promise<Result<unknown>> {
  const schema = answerOf(request.type);
  const answer = await library.handle(request);
  if (!answer.ok) return answer;
  if (schema === undefined) return fail('unavailable', `The Library answered "${request.type}", which library/1.0 has no answer for. Nothing was passed on.`);
  const p = readAnswer(schema, answer.value);
  return p.ok ? p : fail('unavailable', `The Library answered "${request.type}" with something library/1.0 does not allow: ${p.error.message}`);
}

/** The Library's readiness as one of the Gateway's checks. */
export async function libraryProbe(library: LibraryPort): Promise<Probe> {
  const r = await library.ready();
  if (!r.ok) return { name: 'library', ok: false, reason: r.error.message };
  if (r.value.ready) return { name: 'library', ok: true };
  const why = r.value.checks.flatMap((c) => (c.ok ? [] : [c.reason]));
  return { name: 'library', ok: false, reason: `The Library is not ready: ${why.length > 0 ? why.join('; ') : 'it gives no reason'}` };
}
