/**
 * The one serializer for run identity (docs/engine-spec.md §Identity). Nothing else builds or
 * takes apart these strings.
 *
 * - Scope: one running copy of a workflow. The root is its workflow id (`main`); a nested block
 *   run in place is `<scope>/<step>`; copy n of a copies block is `<scope>/<step>#<n>`.
 * - Instance: one step in a scope, `<scope>:<step>`, or item n of an item step `<scope>:<step>#<n>`.
 *   A copy's own place (the copy as a whole) is the instance `<scope>:<step>#<n>` of its block.
 */
import type { InstanceId, ScopeId } from '@flowbench/contracts';

export interface Inst {
  scope: ScopeId;
  step: string;
  /** Item or copy number (1-based). */
  n?: number;
}

const SLUG = /^[A-Za-z0-9_-]+$/;

export function instId(scope: ScopeId, step: string, n?: number): InstanceId {
  if (!SLUG.test(step)) throw new Error(`Not a step id: ${step}`);
  return `${scope}:${step}${n !== undefined ? `#${n}` : ''}`;
}

export function parseInst(id: InstanceId): Inst {
  const at = id.lastIndexOf(':');
  if (at <= 0) throw new Error(`Not an instance id: ${id}`);
  const scope = id.slice(0, at);
  const m = /^(?<step>[A-Za-z0-9_-]+)(?:#(?<n>\d+))?$/.exec(id.slice(at + 1));
  const step = m?.groups?.['step'];
  if (step === undefined) throw new Error(`Not an instance id: ${id}`);
  const n = m?.groups?.['n'];
  return { scope, step, ...(n !== undefined ? { n: Number(n) } : {}) };
}

/** The scope a nested block opens: in place, or as copy n. */
export function childScope(inst: InstanceId, n?: number): ScopeId {
  const p = parseInst(inst);
  return `${p.scope}/${p.step}${n !== undefined ? `#${n}` : ''}`;
}

/** The scope an instance opens, when it opens one: a block run in place, or a copy's own (`main:c#2` → `main/c#2`). */
export function opened(inst: InstanceId): ScopeId {
  return childScope(inst, parseInst(inst).n);
}

/** The instance that opened a scope (its block, or the copy's own place); undefined for the root. */
export function openerOf(scope: ScopeId): InstanceId | undefined {
  const at = scope.lastIndexOf('/');
  if (at < 0) return undefined;
  const m = /^(?<step>[A-Za-z0-9_-]+)(?:#(?<n>\d+))?$/.exec(scope.slice(at + 1));
  const step = m?.groups?.['step'];
  if (step === undefined) throw new Error(`Not a scope id: ${scope}`);
  const n = m?.groups?.['n'];
  return instId(scope.slice(0, at), step, n !== undefined ? Number(n) : undefined);
}

/** Every scope from the root down to this one. */
export function scopeChain(scope: ScopeId): ScopeId[] {
  const out: ScopeId[] = [];
  let s: ScopeId | undefined = scope;
  while (s !== undefined) {
    out.unshift(s);
    const o = openerOf(s);
    s = o ? parseInst(o).scope : undefined;
  }
  return out;
}

/** Whether `id` is `scope` itself or lies inside it. */
export const within = (id: string, scope: ScopeId): boolean => id === scope || id.startsWith(`${scope}/`) || id.startsWith(`${scope}:`);

/** Plain words for an instance: "Implement", "Implement · 3", "Implement (copy 2)". */
export function label(id: InstanceId, name: string): string {
  const p = parseInst(id);
  const copies = p.scope
    .split('/')
    .slice(1)
    .map((seg) => /#(\d+)$/.exec(seg)?.[1])
    .filter(Boolean);
  return `${name}${p.n !== undefined ? ` · ${p.n}` : ''}${copies.length ? ` (copy ${copies.join('.')})` : ''}`;
}
