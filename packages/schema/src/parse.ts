/**
 * parseWorkflow: shape check (rule S0) of an unknown JSON value against flowbench.workflow/v1.
 * One diagnostic per zod issue, in zod's order. Semantic rules live in @flowbench/core.
 */
import type { z } from 'zod';
import type { Diagnostic, DiagnosticTarget, WorkflowFile } from './types.js';
import { WorkflowFileSchema } from './zod.js';

export type ParseResult = { ok: true; value: WorkflowFile } | { ok: false; diagnostics: Diagnostic[] };

type Key = PropertyKey;

/** JSON pointer for a zod path: ["workflows", 0, "steps"] → "/workflows/0/steps". */
export function toPointer(path: readonly Key[]): string {
  return path.map((k) => '/' + String(k).replace(/~/g, '~0').replace(/\//g, '~1')).join('');
}

/** Readable path for messages: ["workflows", 0, "steps", 3, "agent"] → "workflows[0].steps[3].agent". */
export function toDotted(path: readonly Key[]): string {
  let out = '';
  for (const k of path) {
    if (typeof k === 'number') out += `[${k}]`;
    else out += (out ? '.' : '') + String(k);
  }
  return out || '(top level)';
}

function idAt(raw: unknown, path: readonly Key[]): string | undefined {
  let cur: unknown = raw;
  for (const k of path) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[k as string];
  }
  if (cur && typeof cur === 'object' && typeof (cur as { id?: unknown }).id === 'string') {
    return (cur as { id: string }).id;
  }
  return undefined;
}

function targetOf(raw: unknown, path: readonly Key[]): DiagnosticTarget {
  const at: DiagnosticTarget = { pointer: toPointer(path) };
  if (path[0] === 'workflows' && typeof path[1] === 'number') {
    const wf = idAt(raw, path.slice(0, 2));
    if (wf) at.workflow = wf;
    if ((path[2] === 'steps' || path[2] === 'connections') && typeof path[3] === 'number') {
      const id = idAt(raw, path.slice(0, 4));
      if (id) {
        if (path[2] === 'steps') at.step = id;
        else at.connection = id;
      }
    }
  }
  return at;
}

function messageOf(issue: z.core.$ZodIssue): string {
  const msg = issue.message.replace(/\.$/, '');
  return `The file is not a FlowBench workflow: ${toDotted(issue.path)} ${msg}.`;
}

export function parseWorkflow(json: unknown): ParseResult {
  const res = WorkflowFileSchema.safeParse(json);
  if (res.success) return { ok: true, value: res.data };
  const diagnostics: Diagnostic[] = res.error.issues.map((issue) => ({
    rule: 'S0',
    level: 'error',
    message: messageOf(issue),
    at: targetOf(json, issue.path),
  }));
  return { ok: false, diagnostics };
}

/** Parse JSON text, then the shape. A JSON syntax error is reported as S0 too. */
export function parseWorkflowText(text: string): ParseResult {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    return {
      ok: false,
      diagnostics: [
        { rule: 'S0', level: 'error', message: `The file is not a FlowBench workflow: it is not valid JSON (${why}).`, at: {} },
      ],
    };
  }
  return parseWorkflow(json);
}
