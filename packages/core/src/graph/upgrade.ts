/**
 * ADR-0052's migration for a document as a service keeps it (unknown until proven): parsed as a
 * workflow file, then `adoptDerived`. The Registry's one-time drafts upgrade runs it (N7, REG64).
 */
import { parseWorkflow, type WorkflowFile } from '@flowbench/schema';
import { adoptDerived } from './names.js';

/** The upgraded file and what was dropped, or undefined when nothing is (or `doc` is not a workflow file). */
export function adoptDerivedDocument(doc: unknown): { file: WorkflowFile; names: number; ports: number } | undefined {
  const p = parseWorkflow(structuredClone(doc));
  if (!p.ok) return undefined;
  const r = adoptDerived(p.value);
  return r.names + r.ports === 0 ? undefined : { file: p.value, ...r };
}
