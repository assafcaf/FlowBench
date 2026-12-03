/**
 * The workflow tools as `@flowbench/workflow-tools` runs them over a project's shared draft
 * (docs/workflow-tools-spec.md, ADR-0030): this package's `TOOLS` and `callTool`, and the S0
 * shape check, behind that package's `ToolSet` port. The binding lives here because this code is
 * not under the strict compiler yet, and the standard package may not import it.
 */
import { diagnosticLine } from '@flowbench/core';
import { parseWorkflow, type WorkflowFile } from '@flowbench/schema';
import type { DocStore as DraftStore, ToolSet } from '@flowbench/workflow-tools';
import { TOOLS, callTool, type DocStore } from './tools.js';

/** The tools' own store over the port's: a document the port holds was proven by `parse` first. */
const asToolStore = (s: DraftStore): DocStore => ({
  exists: s.exists,
  read: (path, create) => {
    const { doc, created } = s.read(path, create);
    return { doc: doc as unknown as WorkflowFile, created };
  },
  write: (path, doc) => s.write(path, doc as unknown as Record<string, unknown>),
});

export const DRAFT_TOOLSET: ToolSet = {
  tools: TOOLS,
  call: (ctx, name, args) => callTool({ cwd: ctx.cwd, store: asToolStore(ctx.store) }, name, args),
  parse: (doc) => {
    const p = parseWorkflow(doc);
    return p.ok ? { ok: true, doc: p.value as unknown as Record<string, unknown> } : { ok: false, problems: p.diagnostics.map(diagnosticLine) };
  },
};
