/**
 * The checks of the engineering standard that read the whole tree: architecture (A1–A3), stack
 * (TS1–TS3), joining (R1, R2, R8, R9) and the UI's overlays (D7). Each returns findings; the command line prints them.
 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { CONTRACT_FILES, NODE_MINIMUM, NOT_CONTRACT_FILES, contractShapes } from '@flowbench/contracts';
import { checkCycles, checkPackage, workspaceGraph } from './architecture.js';
import { checkDecisions, waitingFor, type Waiting } from './decisions.js';
import type { Finding } from './findings.js';
import { checkJoined } from './joined.js';
import { CHANGES_DIR, checkContracts, REQUEST_DOORS, SHAPES_FILE, writeShapes } from './contracts.js';
import { checkDeployment, DEPLOYMENT_FILE, DEPLOYMENT_SHAPE } from './deployment.js';
import { checkOverlays } from './overlays.js';
import { checkReasons, type CodeFile } from './reasons.js';
import type { StandardPackage } from './policy.js';
import { checkNpmrc, checkPins, checkRegister, checkRuntimeFacts, ciNodeMatrix, parseRegister } from './stack.js';
import { checkTrace } from './trace.js';
import { asManifest, decisionFiles, fileOnMain, filesOnMain, filesUnder, readManifest, readPolicy, readText, sourceFiles, tsFiles, uiFiles, workspaceDirs } from './tree.js';

export const CHECKS = ['architecture', 'contracts', 'decisions', 'deployment', 'stack', 'overlays', 'reasons'] as const;

/** Where main is, for the contracts check (ADR-0055): `origin/main` unless FLOWBENCH_CONTRACTS_BASE names another. */
export const DEFAULT_BASE = 'origin/main';
export type CheckName = (typeof CHECKS)[number];

/** Register rows that are not npm packages: the runtime itself. */
const RUNTIME_ROWS = ['node'];

/** The standard packages that exist in this tree, with their policy, and the ones the policy names that don't yet. */
function presentStandard(root: string): { present: [string, StandardPackage][]; absent: string[] } {
  const entries = Object.entries(readPolicy(root).standard).sort(([a], [b]) => a.localeCompare(b));
  const here = (d: string): boolean => existsSync(join(root, d, 'package.json'));
  return { present: entries.filter(([d]) => here(d)), absent: entries.filter(([d]) => !here(d)).map(([d]) => d) };
}

export function architecture(root: string): Finding[] {
  const policy = readPolicy(root);
  const rootManifest = readManifest(root, 'package.json');
  const out: Finding[] = [];
  const rootTooling = Object.keys(rootManifest.devDependencies);
  for (const t of policy.rootTooling) if (!rootTooling.includes(t)) out.push({ rule: 'A3', where: 'architecture.json', message: `lists ${t} as root tooling, but the root package.json has no such devDependency.` });
  const eslintConfig = readText(root, 'eslint.config.js') ?? '';
  for (const [dir, p] of presentStandard(root).present) {
    const m = readManifest(root, `${dir}/package.json`);
    out.push(...checkPackage(dir, p, asManifest(m), sourceFiles(root, dir), policy.rootTooling));
    out.push(...checkJoined(dir, { tsconfig: readText(root, `${dir}/tsconfig.json`), vitestConfig: readText(root, `${dir}/vitest.config.ts`), eslintConfig }));
  }
  const manifests = workspaceDirs(root, rootManifest.workspaces ?? []).map((d) => asManifest(readManifest(root, `${d}/package.json`)));
  out.push(...checkCycles(workspaceGraph(manifests), policy));
  return out;
}

/** The trace tables the gate checks, when they exist. */
export const TRACE_TABLES = ['tests/scenarios/TRACE.md', 'docs/registry-spec.md', 'docs/compiler-spec.md', 'docs/run-view-spec.md', 'docs/library-spec.md'] as const;

export function decisions(root: string): Finding[] {
  const out = checkDecisions(decisionFiles(root), readText(root, 'docs/decisions/README.md'));
  for (const t of TRACE_TABLES) {
    const table = readText(root, t);
    if (table !== undefined) out.push(...checkTrace(t, table, (p) => readText(root, p)));
  }
  return out;
}

export function stack(root: string): Finding[] {
  const rootManifest = readManifest(root, 'package.json');
  const internal = new Map<string, string>();
  for (const d of workspaceDirs(root, rootManifest.workspaces ?? [])) {
    const m = readManifest(root, `${d}/package.json`);
    internal.set(m.name, m.version);
  }
  const out: Finding[] = [];
  const pinned = new Map<string, string>();
  const engines = new Map<string, string | undefined>([['package.json', rootManifest.engines?.node]]);
  out.push(...checkPins('package.json', rootManifest.devDependencies, internal));
  for (const [name, v] of Object.entries(rootManifest.devDependencies)) pinned.set(name, v);
  for (const [dir] of presentStandard(root).present) {
    const m = readManifest(root, `${dir}/package.json`);
    engines.set(`${dir}/package.json`, m.engines?.node);
    out.push(...checkPins(`${dir}/package.json`, m.dependencies, internal));
    for (const [name, v] of Object.entries(m.dependencies)) {
      if (internal.has(name)) continue;
      const before = pinned.get(name);
      if (before !== undefined && before !== v) out.push({ rule: 'TS1', where: `${dir}/package.json`, message: `pins ${name} at ${v}, but another package pins it at ${before}. One version per dependency.` });
      pinned.set(name, v);
    }
  }
  const register = readText(root, 'docs/stack.md');
  if (register === undefined) out.push({ rule: 'TS2', where: 'docs/stack.md', message: 'is missing. Every pinned dependency has a row there.' });
  const rows = parseRegister(register ?? '');
  out.push(...checkRegister(pinned, rows, RUNTIME_ROWS));
  out.push(...checkNpmrc(readText(root, '.npmrc')));
  const ci = readText(root, '.github/workflows/ci.yml');
  out.push(
    ...checkRuntimeFacts({
      minimum: NODE_MINIMUM,
      engines,
      nvmrc: readText(root, '.nvmrc'),
      ciNodes: ci === undefined ? undefined : ciNodeMatrix(ci),
      registerNode: rows.find((r) => r.name === 'node')?.version,
    }),
  );
  return out;
}

/** The folders that hold UI code and style sheets (D7). */
export const UI_ROOTS = ['apps/web/src'] as const;

/** D7 (ADR-0053): overlays open in the top layer; stacking uses the --z-* tokens. */
export function overlays(root: string): Finding[] {
  return checkOverlays(UI_ROOTS.flatMap((d) => uiFiles(root, d)));
}

/** The code that answers or reads answers: every workspace's src, and the web app's own server. */
function clientCode(root: string): CodeFile[] {
  const rootManifest = readManifest(root, 'package.json');
  const dirs = [...workspaceDirs(root, rootManifest.workspaces ?? []).map((d) => `${d}/src`), 'apps/web/server'].filter((d) => existsSync(join(root, d)));
  return dirs.flatMap((d) => sourceFiles(root, d).map((f) => ({ path: `${d}/${f.path}`, text: readText(root, `${d}/${f.path}`) ?? '' })));
}

/** A10 (ADR-0055): a client explains a refusal from the reason in its body, never from the HTTP status. */
export function reasons(root: string): Finding[] {
  return checkReasons(clientCode(root));
}

/** A8 (ADR-0055): the kept shapes match the contracts, and each contract's version follows its changes since main. */
export function contracts(root: string, base: string = DEFAULT_BASE): Finding[] {
  // a tree with no contracts package has nothing to keep (the checks' own test trees)
  if (!existsSync(join(root, 'packages', 'contracts', 'package.json'))) return [];
  return checkContracts({
    now: contractShapes(),
    sources: tsFiles(root, 'packages/contracts/src'),
    listed: CONTRACT_FILES.map((c) => c.file),
    notContracts: NOT_CONTRACT_FILES,
    kept: readText(root, SHAPES_FILE),
    base: fileOnMain(root, SHAPES_FILE, base),
    doors: requestDoors(root),
    changes: { now: filesUnder(root, CHANGES_DIR), base: filesOnMain(root, CHANGES_DIR, base) },
  });
}

/** A9 (ADR-0055 item 5): a change to the compose files or the env examples bumps the deployment version. */
export function deployment(root: string, base: string = DEFAULT_BASE): Finding[] {
  const source = readText(root, DEPLOYMENT_FILE);
  if (source === undefined) return [];
  const files = readdirSync(root).filter(DEPLOYMENT_SHAPE).sort().map((path) => ({ path, now: readText(root, path) ?? '', base: fileOnMain(root, path, base) }));
  return checkDeployment({ source, baseSource: fileOnMain(root, DEPLOYMENT_FILE, base), compose: readText(root, 'compose.yaml'), files });
}

/** The files where services read what they are asked (`REQUEST_DOORS`), with their text. */
function requestDoors(root: string): { path: string; text: string }[] {
  const out: { path: string; text: string }[] = [];
  for (const dir of readdirSync(join(root, 'packages'))) {
    for (const file of ['http.ts', 'live.ts', 'channel.ts']) {
      const path = `packages/${dir}/src/${file}`;
      if (!REQUEST_DOORS(path)) continue;
      const text = readText(root, path);
      if (text !== undefined) out.push({ path, text });
    }
  }
  return out;
}

/** The text `contracts --write` keeps in packages/contracts/shapes.json. */
export function shapesText(): string {
  return writeShapes(contractShapes());
}

export function runCheck(name: CheckName, root: string, base: string = DEFAULT_BASE): Finding[] {
  switch (name) {
    case 'architecture':
      return architecture(root);
    case 'contracts':
      return contracts(root, base);
    case 'decisions':
      return decisions(root);
    case 'deployment':
      return deployment(root, base);
    case 'stack':
      return stack(root);
    case 'overlays':
      return overlays(root);
    case 'reasons':
      return reasons(root);
  }
}

/** The policy's packages that are not in this tree yet: printed, so an absence is never silent. */
export function notYetPresent(root: string): string[] {
  return presentStandard(root).absent;
}

/** What waits for assaf's approval: printed with the decisions check. */
export function waiting(root: string): Waiting {
  return waitingFor(decisionFiles(root), readText(root, 'docs/assumptions.md'));
}
