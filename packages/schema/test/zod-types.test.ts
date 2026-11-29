import { describe, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';
import type { Connection, Library, Step, Workflow, WorkflowFile } from '../src/types.js';
import type { ConnectionSchema, LibrarySchema, StepSchema, WorkflowFileSchema, WorkflowSchema } from '../src/zod.js';

// Checked by `tsc` (npm run typecheck): zod's inferred types equal the frozen contract.
describe('zod mirrors types.ts', () => {
  it('WorkflowFile', () => {
    expectTypeOf<z.output<typeof WorkflowFileSchema>>().toEqualTypeOf<WorkflowFile>();
    expectTypeOf<z.input<typeof WorkflowFileSchema>>().toEqualTypeOf<WorkflowFile>();
  });
  it('parts', () => {
    expectTypeOf<z.output<typeof LibrarySchema>>().toEqualTypeOf<Library>();
    expectTypeOf<z.output<typeof WorkflowSchema>>().toEqualTypeOf<Workflow>();
    expectTypeOf<z.output<typeof StepSchema>>().toEqualTypeOf<Step>();
    expectTypeOf<z.output<typeof ConnectionSchema>>().toEqualTypeOf<Connection>();
  });
});
