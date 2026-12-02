/**
 * Tech-stack rules TS1–TS4 (docs/engineering-standard.md), checked from what the tree holds:
 *
 * - TS1: every dependency of a standard package, and every root devDependency, is pinned to an exact
 *   version, and internal packages are pinned to the version they have.
 * - TS2: every one of them has a row in the stack register (docs/stack.md) at the same version.
 * - TS3: one minimum Node everywhere: `engines.node` in the root and in each standard package, the
 *   runtime check in contracts, and the minimum Node in CI; `.nvmrc` is an exact release at or
 *   above it, and CI also runs the current Node.
 *
 * Pure: the caller reads the files and passes them in.
 */
import type { Finding } from './findings.js';

const EXACT = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function isExact(version: string): boolean {
  return EXACT.test(version);
}

/** Compare two exact versions: negative, zero or positive. Both must be exact (the caller proves it). */
export function compareExact(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (const [i, x] of pa.entries()) {
    const d = x - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** TS1: exact pins. `internal` maps each workspace package name to its own version. */
export function checkPins(where: string, deps: Readonly<Record<string, string>>, internal: ReadonlyMap<string, string>): Finding[] {
  const out: Finding[] = [];
  for (const [name, spec] of Object.entries(deps)) {
    const own = internal.get(name);
    if (own !== undefined && spec !== own) out.push({ rule: 'TS1', where, message: `pins ${name} to "${spec}". Pin it to its own version, "${own}".` });
    else if (own === undefined && !isExact(spec)) out.push({ rule: 'TS1', where, message: `pins ${name} to "${spec}", a range. Pin an exact version (major.minor.patch), so every install is the one reviewed.` });
  }
  return out;
}

/** One row of the stack register. */
export interface RegisterRow {
  name: string;
  version: string;
}

/**
 * The register's rows: every table row whose first two cells are a code-formatted name and version,
 * `| \`zod\` | \`4.6.7\` | …`. Rows of other tables are not rows of the register.
 */
export function parseRegister(markdown: string): RegisterRow[] {
  const rows: RegisterRow[] = [];
  for (const line of markdown.split('\n')) {
    const m = /^\|\s*`(?<name>[^`]+)`\s*\|\s*`(?<version>[^`]+)`\s*\|/.exec(line);
    const name = m?.groups?.['name'];
    const version = m?.groups?.['version'];
    if (name !== undefined && version !== undefined) rows.push({ name, version });
  }
  return rows;
}

/** TS2: each pinned dependency has a register row at the same version; each row names something still pinned. */
export function checkRegister(pinned: ReadonlyMap<string, string>, rows: readonly RegisterRow[], extraRows: readonly string[]): Finding[] {
  const out: Finding[] = [];
  const byName = new Map<string, string>();
  for (const r of rows) {
    if (byName.has(r.name)) out.push({ rule: 'TS2', where: 'docs/stack.md', message: `lists ${r.name} twice. Keep one row.` });
    byName.set(r.name, r.version);
  }
  for (const [name, version] of pinned) {
    const row = byName.get(name);
    if (row === undefined) out.push({ rule: 'TS2', where: 'docs/stack.md', message: `has no row for ${name} ${version}. Add why it is used and what else was considered.` });
    else if (row !== version) out.push({ rule: 'TS2', where: 'docs/stack.md', message: `lists ${name} at ${row}, but it is pinned at ${version}. Review the change and update the row.` });
  }
  for (const name of byName.keys()) if (!pinned.has(name) && !extraRows.includes(name)) out.push({ rule: 'TS2', where: 'docs/stack.md', message: `lists ${name}, which nothing pins any more. Remove the row.` });
  return out;
}

/** What TS3 reads. */
export interface RuntimeFacts {
  /** `NODE_MINIMUM` from @flowbench/contracts. */
  minimum: string;
  /** `engines.node` per package.json path. A missing field is `undefined`. */
  engines: ReadonlyMap<string, string | undefined>;
  /** The content of `.nvmrc`, or undefined when the file is missing. */
  nvmrc: string | undefined;
  /** The Node versions in the CI matrix, or undefined when the matrix line is missing. */
  ciNodes: readonly string[] | undefined;
  /** The Node row of the stack register, if any. */
  registerNode: string | undefined;
}

/** TS3: one minimum Node everywhere. */
export function checkRuntimeFacts(f: RuntimeFacts): Finding[] {
  const out: Finding[] = [];
  const want = `>=${f.minimum}`;
  if (!isExact(f.minimum)) out.push({ rule: 'TS3', where: 'packages/contracts/src/service.ts', message: `NODE_MINIMUM is "${f.minimum}". It must be an exact release.` });
  for (const [where, engines] of f.engines) {
    if (engines !== want) out.push({ rule: 'TS3', where, message: `has engines.node ${engines === undefined ? 'missing' : `"${engines}"`}. It must be "${want}", equal to NODE_MINIMUM in contracts.` });
  }
  const nvmrc = f.nvmrc?.trim();
  if (nvmrc === undefined) out.push({ rule: 'TS3', where: '.nvmrc', message: 'is missing. Add the exact Node release developers use.' });
  else if (!isExact(nvmrc)) out.push({ rule: 'TS3', where: '.nvmrc', message: `says "${nvmrc}". Write an exact release, such as ${f.minimum}.` });
  else if (isExact(f.minimum) && compareExact(nvmrc, f.minimum) < 0) out.push({ rule: 'TS3', where: '.nvmrc', message: `says ${nvmrc}, older than the minimum ${f.minimum}.` });
  if (f.ciNodes === undefined) out.push({ rule: 'TS3', where: '.github/workflows/ci.yml', message: 'has no "node: [...]" matrix line. CI runs the gate on the minimum and the current Node.' });
  else {
    for (const v of f.ciNodes) if (!isExact(v)) out.push({ rule: 'TS3', where: '.github/workflows/ci.yml', message: `runs Node "${v}". Name an exact release, so a CI run can be repeated.` });
    if (!f.ciNodes.includes(f.minimum)) out.push({ rule: 'TS3', where: '.github/workflows/ci.yml', message: `does not run the minimum Node ${f.minimum}.` });
    const newer = f.ciNodes.filter((v) => isExact(v) && isExact(f.minimum) && compareExact(v, f.minimum) > 0);
    if (newer.length === 0) out.push({ rule: 'TS3', where: '.github/workflows/ci.yml', message: 'runs no Node newer than the minimum. Add the current LTS release.' });
  }
  if (f.registerNode !== f.minimum) out.push({ rule: 'TS3', where: 'docs/stack.md', message: `lists Node at ${f.registerNode ?? 'no row'}; the minimum is ${f.minimum}. The Node row names the minimum.` });
  return out;
}

/** The Node versions of the CI matrix: the line `node: ['24.11.0', '26.14.0']`. Undefined when there is none, or more than one. */
export function ciNodeMatrix(yaml: string): string[] | undefined {
  const lines = yaml.split('\n').filter((l) => /^\s*node:\s*\[/.test(l));
  const only = lines.length === 1 ? lines[0] : undefined;
  const inner = only === undefined ? undefined : /\[(?<list>[^\]]*)\]/.exec(only)?.groups?.['list'];
  if (inner === undefined) return undefined;
  return inner
    .split(',')
    .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
    .filter((s) => s.length > 0);
}

/** TS4: no dependency runs an install script. `.npmrc` holds the line `ignore-scripts=true`. */
export function checkNpmrc(npmrc: string | undefined): Finding[] {
  const lines = (npmrc ?? '').split('\n').map((l) => l.trim());
  if (lines.includes('ignore-scripts=true')) return [];
  return [{ rule: 'TS4', where: '.npmrc', message: `${npmrc === undefined ? 'is missing' : 'does not say "ignore-scripts=true"'}. No dependency may run an install script (ADR-0011).` }];
}
