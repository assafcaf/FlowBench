/**
 * The port the tool loop runs the workflow-editing tools through (docs/workflow-tools-spec.md WT3,
 * ADR-0036). The tools themselves are `@flowbench/mcp`'s (`TOOLS`, `callTool`, `DocStore`), the
 * same ones the CLI and the studio run; that package is older code the strict compiler (R1) does
 * not accept yet, so this package never imports it. Its composition root
 * (`packages/mcp/src/draft-main.ts`) passes the binding in.
 */
import type { z } from 'zod';

/** A workflow document as the tools hold it: a JSON object. Its shape is proven by `ToolSet.parse`. */
export type Doc = Record<string, unknown>;

/** Where a tool reads and writes the documents it names by path. */
export interface DocStore {
  exists: (path: string) => boolean;
  read: (path: string, create?: boolean) => { doc: Doc; created: boolean };
  write: (path: string, doc: Doc) => void;
}

/** One tool, as an MCP server lists it. */
export interface ToolSpec {
  name: string;
  title: string;
  description: string;
  input: z.ZodRawShape;
  readOnly: boolean;
}

/** What a tool answers: `ok`, and whatever else the tool says. A refusal is `ok: false` with `error`. */
export interface ToolAnswer {
  ok: boolean;
  [k: string]: unknown;
}

/** S0: whether a document is a workflow the tools can read, and the findings when it is not. */
export type Parsed = { ok: true; doc: Doc } | { ok: false; problems: string[] };

export interface ToolSet {
  tools: readonly ToolSpec[];
  /** Run one tool. Relative paths resolve against `cwd`; documents come from `store`. Never throws. */
  call: (ctx: { cwd: string; store: DocStore }, name: string, args: Record<string, unknown>) => ToolAnswer;
  parse: (doc: unknown) => Parsed;
}
