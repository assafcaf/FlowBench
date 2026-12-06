/**
 * "Import workflow into this project" (authoring QA 9): a .json file's workflows join the open
 * project, its Library merged by content (`importWorkflows` in core). It is an edit like any
 * other: it goes into the draft, and Undo takes it back.
 */
import { importWorkflows, type ClashChoice, type ImportResult } from '@flowbench/core';
import type { WorkflowFile } from '@flowbench/schema';
import { editor } from './editor';

/** Applies the import to the open draft; answers what it did, or undefined when no draft took it. */
export function applyImport(incoming: WorkflowFile, choices: ReadonlyMap<string, ClashChoice>): ImportResult | undefined {
  const st = editor().getState();
  if (!st.draft) return undefined;
  let out: ImportResult | undefined;
  st.edit((d) => {
    const r = importWorkflows(d, incoming, choices);
    d.library = r.file.library;
    d.workflows = r.file.workflows;
    if (r.file.params !== undefined) d.params = r.file.params;
    out = r;
  });
  return out;
}

/** One line on what an import did, for the toast. */
export function importSaid(r: ImportResult, file: string): string {
  const n = r.workflows.length;
  const parts = [`${String(n)} workflow${n === 1 ? '' : 's'}`];
  if (r.added.length) parts.push(`${String(r.added.length)} Library entr${r.added.length === 1 ? 'y' : 'ies'} added`);
  if (r.same.length) parts.push(`${String(r.same.length)} already here`);
  if (r.renamed.length) parts.push(`${String(r.renamed.length)} renamed`);
  return `Imported ${file} into this project: ${parts.join(', ')}.`;
}
