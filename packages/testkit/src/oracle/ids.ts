/**
 * Run identity as the contract states it (packages/contracts/src/engine.ts):
 * - a scope is one running copy of a workflow: `main`, a nested block `main/build`, a copy
 *   `main/build#2`, a copy inside a copy `main/build#2/tests#1`;
 * - an instance is one step in a scope: `main/build#2:implement`, an item of it `…:implement#3`.
 *
 * Written here from the contract's words, not imported from the engine, so a change to the
 * engine's serializer that breaks the contract shows up as a failing test.
 */
const SLUG = '[A-Za-z0-9_-]+';
const SEG = `${SLUG}(?:#[1-9][0-9]*)?`;
export const SCOPE_RE = new RegExp(`^${SLUG}(?:/${SEG})*$`);
export const INST_RE = new RegExp(`^(${SLUG}(?:/${SEG})*):(${SLUG})(?:#([1-9][0-9]*))?$`);

export interface ParsedInst {
  scope: string;
  step: string;
  n?: number;
}

export function parseInstId(id: string): ParsedInst | undefined {
  const m = INST_RE.exec(id);
  const scope = m?.[1];
  const step = m?.[2];
  if (scope === undefined || step === undefined) return undefined;
  const n = m?.[3];
  return { scope, step, ...(n !== undefined ? { n: Number(n) } : {}) };
}

export const isScopeId = (s: string): boolean => SCOPE_RE.test(s);

/** The instance that owns items or copies: `…:step#3` → `…:step`. */
export const ownerId = (id: string): string => id.replace(/#[0-9]+$/, '');

/** The block instance that opened a scope (`main/w#2` → `main:w#2`), or undefined for the root. */
export function openerId(scope: string): string | undefined {
  const at = scope.lastIndexOf('/');
  if (at < 0) return undefined;
  return `${scope.slice(0, at)}:${scope.slice(at + 1)}`;
}

/** Whether an id is the scope or lies inside it. */
export const inside = (id: string, scope: string): boolean => id === scope || id.startsWith(`${scope}/`) || id.startsWith(`${scope}:`);
