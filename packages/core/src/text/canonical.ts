import type { WorkflowFile } from '@flowbench/schema';
import { sha256Hex } from './hash.js';

/** Recursively sort object keys (byte order); arrays keep their order; undefined fields drop. */
export function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value).sort()) {
      const v = (value as Record<string, unknown>)[k];
      if (v !== undefined) out[k] = sortKeys(v);
    }
    return out;
  }
  return value;
}

/**
 * Canonical JSON text: keys sorted, `indent` spaces (default 2; 0 = one line), LF, and a
 * trailing newline when indented. The same value always gives the same bytes.
 */
export function canonicalJson(value: unknown, indent = 2): string {
  const text = JSON.stringify(sortKeys(value), null, indent || undefined);
  return indent ? text + '\n' : text;
}

/** The workflow file without canvas layout (layout never changes what is compiled). */
export function withoutLayout(file: WorkflowFile): WorkflowFile {
  return { ...file, workflows: file.workflows.map(({ layout: _layout, ...wf }) => wf) };
}

/** FileTree.sourceHash: sha256 of the canonical WorkflowFile, layout removed, keys sorted. */
export function sourceHash(file: WorkflowFile): string {
  return sha256Hex(canonicalJson(withoutLayout(file), 0));
}
