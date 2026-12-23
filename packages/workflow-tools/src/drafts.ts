/**
 * The port the tools reach a project's shared draft through (docs/workflow-tools-spec.md WT2).
 * It has the Registry's semantics (`draft.get`, `draft.save` in `registry/1.1`): a draft has a
 * revision, and a save names the revision it was read at. A save from an older revision is
 * `conflict`: the draft moved on, and the caller reads again before deciding anything.
 *
 * The tools never import the Registry: the HTTP adapter (`gateway.ts`) reaches it through the
 * Gateway as the person, and tests use an in-memory fake.
 */
import type { ProtectedPart, Result } from '@flowbench/contracts';
import type { Doc } from './toolset.js';

/** The draft as it was read: the document (a JSON object) and the revision it is at. */
export interface DraftRead {
  doc: Doc;
  revision: number;
  /** ADR-0066: the parts a person protected, which an agent's save may not change (absent: none). */
  protected?: readonly ProtectedPart[];
}

export interface Drafts {
  /** The project's draft now. `not_found` when there is no such project (or the person may not see it). */
  read: (project: string) => Promise<Result<DraftRead>>;
  /**
   * Replace the draft with `doc` if it is still at `expectedRevision`; the answer is the new
   * revision. `conflict` when it moved on; nothing is written then. The same `idempotencyKey`
   * sent twice is one save.
   */
  save: (project: string, doc: Doc, expectedRevision: number, idempotencyKey: string) => Promise<Result<{ revision: number }>>;
}
