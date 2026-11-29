/**
 * The workflow file on disk: read it as plain JSON (key order kept), write it atomically
 * (temp file in the same folder, then rename) in the web app's format (2 spaces, LF, final
 * newline), so the editor, the CLI and an agent all read and write the same bytes.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import type { WorkflowFile } from '@flowbench/schema';
import { ToolError, blankWorkflow, slugify } from './ops.js';

/** The text a saved workflow holds; equals the web app's `docText`. */
export const serialize = (doc: unknown): string => JSON.stringify(doc, null, 2) + '\n';

export function exists(file: string): boolean {
  return existsSync(file);
}

/** Reads a workflow file as JSON. Missing + `create` → a blank workflow named after the file. */
export function readDoc(file: string, create = false): { doc: WorkflowFile; created: boolean } {
  if (!existsSync(file)) {
    if (!create) throw new ToolError(`${file} does not exist. Create it with new_workflow.`);
    return { doc: blankWorkflow({ name: defaultName(file) }), created: true };
  }
  if (statSync(file).isDirectory()) throw new ToolError(`${file} is a folder. Give the path to a workflow .json file.`);
  const text = readFileSync(file, 'utf8');
  try {
    return { doc: JSON.parse(text) as WorkflowFile, created: false };
  } catch (e) {
    throw new ToolError(`${file} is not valid JSON (${(e as Error).message}). Fix it by hand, or start again with new_workflow and overwrite: true.`);
  }
}

/** A harness name from the file: "review-loop.workflow.json" → "review-loop"; else the folder. */
export function defaultName(file: string): string {
  const b = basename(file).replace(/\.json$/i, '').replace(/\.workflow$/i, '');
  const raw = b && b !== 'workflow' ? b : basename(dirname(file)) || 'workflow';
  return slugify(raw, 'workflow');
}

export function writeDoc(file: string, doc: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, serialize(doc));
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}
