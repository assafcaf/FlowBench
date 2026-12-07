/**
 * Reading the repository for the checks: the only file I/O in this package. Every file read from
 * the tree is proven before a check sees it (R4), and every walk is bounded (R5).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import ts from 'typescript';
import { z } from 'zod';
import { CheckFault } from './findings.js';
import type { Manifest, SourceFile } from './architecture.js';
import { Policy } from './policy.js';

/** Bounds of a walk through one package (R5). Reaching one is a fault, never a partial answer. */
export const WALK_LIMITS = { depth: 16, files: 5000 } as const;
const SKIP = new Set(['node_modules', 'dist', 'coverage', '.turbo']);
const CODE = /\.(?:[cm]?ts|[cm]?js|tsx|jsx)$/;

const Deps = z.record(z.string(), z.string()).default({});
const ManifestFile = z.object({
  name: z.string().min(1),
  version: z.string().min(1),
  engines: z.object({ node: z.string().optional() }).optional(),
  workspaces: z.array(z.string()).optional(),
  dependencies: Deps,
  devDependencies: Deps,
  peerDependencies: Deps,
  optionalDependencies: Deps,
});
export type ManifestFile = z.infer<typeof ManifestFile>;

export function readText(root: string, path: string): string | undefined {
  const full = join(root, path);
  return existsSync(full) ? readFileSync(full, 'utf8') : undefined;
}

function readJson(root: string, path: string): unknown {
  const text = readText(root, path);
  if (text === undefined) throw new CheckFault(`${path} is missing.`);
  try {
    return JSON.parse(text) as unknown;
  } catch (e) {
    throw new CheckFault(`${path} is not valid JSON: ${e instanceof Error ? e.message : 'unreadable'}`);
  }
}

function prove<S extends z.ZodType>(schema: S, value: unknown, path: string): z.infer<S> {
  const r = schema.safeParse(value);
  if (!r.success) throw new CheckFault(`${path} is not what the checks expect: ${r.error.issues.map((i) => `${i.path.map(String).join('.') || 'the file'}: ${i.message}`).join('; ')}`);
  return r.data;
}

export function readManifest(root: string, path: string): ManifestFile {
  return prove(ManifestFile, readJson(root, path), path);
}

export function asManifest(m: ManifestFile): Manifest {
  return { name: m.name, dependencies: m.dependencies, devDependencies: m.devDependencies, peerDependencies: m.peerDependencies, optionalDependencies: m.optionalDependencies };
}

export function readPolicy(root: string): Policy {
  return prove(Policy, readJson(root, 'architecture.json'), 'architecture.json');
}

/**
 * The workspace package directories, from the root's `workspaces` globs. Only the form `<dir>/*`
 * is used in this repository; any other form is a fault, so a new form is never misread.
 */
export function workspaceDirs(root: string, globs: readonly string[]): string[] {
  const dirs: string[] = [];
  for (const g of globs) {
    const m = /^(?<parent>[a-z0-9-]+)\/\*$/.exec(g)?.groups?.['parent'];
    if (m === undefined) throw new CheckFault(`The workspace glob "${g}" is not of the form <dir>/*. Teach tree.ts the new form before using it.`);
    const parent = join(root, m);
    if (!existsSync(parent)) continue;
    for (const e of readdirSync(parent, { withFileTypes: true })) if (e.isDirectory() && existsSync(join(parent, e.name, 'package.json'))) dirs.push(`${m}/${e.name}`);
  }
  return dirs.sort();
}

/** Every code file of a package with what it imports, read by the TypeScript scanner (imports, re-exports, `import()` and `require`). */
export interface WalkLimits {
  depth: number;
  files: number;
}

export function sourceFiles(root: string, dir: string, limits: WalkLimits = WALK_LIMITS): SourceFile[] {
  const base = join(root, dir);
  const out: SourceFile[] = [];
  const walk = (at: string, depth: number): void => {
    if (depth > limits.depth) throw new CheckFault(`${relative(root, at)} is nested deeper than ${String(limits.depth)} folders (bound R5).`);
    for (const e of readdirSync(at, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (SKIP.has(e.name) || e.name.startsWith('.')) continue;
      const full = join(at, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else if (e.isFile() && CODE.test(e.name)) {
        if (out.length >= limits.files) throw new CheckFault(`${dir} holds more than ${String(limits.files)} code files (bound R5).`);
        const text = readFileSync(full, 'utf8');
        const imports = ts.preProcessFile(text, true, true).importedFiles.map((f) => f.fileName);
        out.push({ path: relative(base, full).split(sep).join('/'), imports });
      }
    }
  };
  if (!statSync(base).isDirectory()) throw new CheckFault(`${dir} is not a folder.`);
  walk(base, 0);
  return out;
}

/** Every style sheet and code file under a UI folder, with its text (for D7, overlays.ts). Paths
 *  are from the repository root. A folder that is not in this tree gives none. Bounded (R5). */
export function uiFiles(root: string, dir: string, limits: WalkLimits = WALK_LIMITS): { path: string; text: string }[] {
  const base = join(root, dir);
  if (!existsSync(base)) return [];
  const out: { path: string; text: string }[] = [];
  const walk = (at: string, depth: number): void => {
    if (depth > limits.depth) throw new CheckFault(`${relative(root, at)} is nested deeper than ${String(limits.depth)} folders (bound R5).`);
    for (const e of readdirSync(at, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (SKIP.has(e.name) || e.name.startsWith('.')) continue;
      const full = join(at, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else if (e.isFile() && (CODE.test(e.name) || e.name.endsWith('.css'))) {
        if (out.length >= limits.files) throw new CheckFault(`${dir} holds more than ${String(limits.files)} files (bound R5).`);
        out.push({ path: relative(root, full).split(sep).join('/'), text: readFileSync(full, 'utf8') });
      }
    }
  };
  walk(base, 0);
  return out;
}

/** The ADR files of docs/decisions, without the README. */
export function decisionFiles(root: string): { file: string; text: string }[] {
  const dir = join(root, 'docs', 'decisions');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.md') && f !== 'README.md')
    .sort()
    .map((file) => ({ file, text: readFileSync(join(dir, file), 'utf8') }));
}

/** The `.ts` files directly in a folder. */
export function tsFiles(root: string, dir: string): string[] {
  const full = join(root, dir);
  return existsSync(full) ? readdirSync(full).filter((f) => f.endsWith('.ts')).sort() : [];
}

/**
 * A file as main has it, at the commit this tree branched from. `FLOWBENCH_CONTRACTS_BASE` names
 * another base (a branch or commit). CI fetches main with the checkout (fetch-depth 0).
 */
export function fileOnMain(root: string, path: string, base: string): { text: string } | { absent: true } | { unreadable: string } {
  const git = (args: string[]): string => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024 });
  let at: string;
  try {
    at = git(['merge-base', 'HEAD', base]).trim();
  } catch {
    return { unreadable: `git cannot find ${base} in this checkout. Fetch it (git fetch origin main), or name another base in FLOWBENCH_CONTRACTS_BASE.` };
  }
  try {
    return { text: git(['show', `${at}:${path}`]) };
  } catch {
    return { absent: true };
  }
}

/** The files under `dir` (relative to it) at the commit this tree branched from `base`; undefined when git cannot say. */
export function filesOnMain(root: string, dir: string, base: string): string[] | undefined {
  const git = (args: string[]): string => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024 });
  try {
    const at = git(['merge-base', 'HEAD', base]).trim();
    return git(['ls-tree', '-r', '--name-only', at, '--', dir]).split('\n').filter((l) => l !== '').map((l) => l.slice(dir.length + 1)).sort();
  } catch {
    return undefined;
  }
}

/** Every file under `dir`, relative to it, sorted; none when it does not exist. */
export function filesUnder(root: string, dir: string): string[] {
  const full = join(root, dir);
  if (!existsSync(full)) return [];
  return (readdirSync(full, { recursive: true, withFileTypes: true })).filter((d) => d.isFile()).map((d) => relative(full, join(d.parentPath, d.name)).split('\\').join('/')).sort();
}
