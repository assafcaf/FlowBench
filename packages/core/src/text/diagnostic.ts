/** One plain line per diagnostic, shared by the CLI and the MCP server. Pure. */
import type { Diagnostic, DiagnosticTarget } from '@flowbench/schema';

/** Where a diagnostic points, by name, always workflow first: "main › review", "main › review.plan",
 *  "main › connection c2 (port plan)", "agent planner". */
export function whereOf(at: DiagnosticTarget): string {
  const parts: string[] = [];
  const path: string[] = at.workflow ? [at.workflow] : [];
  if (at.step) path.push(at.port ? `${at.step}.${at.port}` : at.step);
  if (at.connection) path.push(`connection ${at.connection}${at.port && !at.step ? ` (port ${at.port})` : ''}`);
  else if (at.port && !at.step) path.push(`port ${at.port}`);
  if (path.length) parts.push(path.join(' › '));
  if (at.entity) parts.push(`${at.entity.kind} ${at.entity.name}`);
  if (!parts.length && at.pointer) parts.push(at.pointer);
  return parts.join(', ');
}

/** "ERROR   C12 main › review.plan: Input …" (both levels padded to the same width). */
export function diagnosticLine(d: Diagnostic): string {
  const where = whereOf(d.at);
  return `${d.level === 'error' ? 'ERROR  ' : 'WARNING'} ${d.rule}${where ? ` ${where}` : ''}: ${d.message}`;
}
