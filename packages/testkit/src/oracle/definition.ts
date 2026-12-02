/**
 * The part of a workflow file the oracle reads, proven at the boundary (R4). The oracle does not take
 * the schema package's types: it needs four fields, and it must say so itself rather than trust a type
 * that is only asserted after JSON.parse. Unknown fields are kept and ignored (a newer workflow format
 * may add some); a missing or wrong field among these is an error, never a silent skip.
 * Assumption T3 in docs/assumptions.md.
 */
import { z } from 'zod';

const End = z.looseObject({ step: z.string().min(1), port: z.string().optional() });

export const DefinitionViewSchema = z.looseObject({
  workflows: z.array(
    z.looseObject({
      id: z.string().min(1),
      steps: z.array(z.looseObject({ id: z.string().min(1), kind: z.string().min(1) })),
      connections: z.array(z.looseObject({ kind: z.string().min(1), from: End, to: End })),
    }),
  ),
});

export type DefinitionView = z.infer<typeof DefinitionViewSchema>;
export type DefinitionConnection = DefinitionView['workflows'][number]['connections'][number];

/** The definition as the oracle reads it, or an error naming the first field that does not fit. */
export function readDefinition(raw: unknown): DefinitionView {
  const r = DefinitionViewSchema.safeParse(raw);
  if (!r.success) {
    const first = r.error.issues[0];
    throw new Error(`the workflow definition does not have the shape the oracle reads: ${first ? `${first.path.join('.')}: ${first.message}` : 'unknown'}`);
  }
  return r.data;
}
