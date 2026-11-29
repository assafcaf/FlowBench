/**
 * Disk side of the CLI: read a workflow file, turn a workflow.json or a harness folder into a
 * FileTree, and write a compiled tree to --out. The target-repo snapshot reader and the plan
 * applier are the kit's (`@flowbench/kit/node`, the same code bin/dress.mjs runs).
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { compile } from '@flowbench/core';
import { KIT } from '@flowbench/kit';
import { readHarness } from '@flowbench/kit/node';
import { parseWorkflowText, type Diagnostic, type FileTree } from '@flowbench/schema';

/** @flowbench/core's version, written into VERSION, the manifest and the harness lock. */
export const COMPILER_VERSION = '0.1.0';

/** A problem the user fixes by changing what they passed (exit `code`). */
export class InputError extends Error {
  constructor(message: string, readonly code: 1 | 2 = 2) {
    super(message);
  }
}

export const isDir = (p: string): boolean => existsSync(p) && statSync(p).isDirectory();

/** Read and parse a JSON file. Returns the JSON value, or the S0 diagnostics for bad JSON. */
export function readWorkflow(file: string): { ok: true; json: unknown } | { ok: false; diagnostics: Diagnostic[] } {
  if (!existsSync(file)) throw new InputError(`${file} does not exist. Give the path to a workflow.json.`);
  if (isDir(file)) throw new InputError(`${file} is a folder. Give the path to a workflow.json file.`);
  const text = readFileSync(file, 'utf8');
  try {
    return { ok: true, json: JSON.parse(text) as unknown };
  } catch {
    const parsed = parseWorkflowText(text); // not JSON: S0 with the parser's words
    return parsed.ok ? { ok: true, json: parsed.value } : { ok: false, diagnostics: parsed.diagnostics };
  }
}

export type Loaded = { ok: true; tree: FileTree; from: 'workflow' | 'harness' } | { ok: false; diagnostics: Diagnostic[] };

/** A harness folder as it is on disk, or a workflow.json compiled in memory. */
export function loadTree(path: string, targets?: string[]): Loaded {
  if (isDir(path)) {
    let tree: FileTree;
    try {
      tree = readHarness(path);
    } catch (e) {
      throw new InputError(`${(e as Error).message} Give a folder written by \`flowbench compile\`, or a workflow.json.`, 1);
    }
    if (targets) {
      const have = harnessTargets(tree);
      if ([...have].sort().join(',') !== [...targets].sort().join(','))
        throw new InputError(`${path} was compiled for ${have.join(', ')}, not ${targets.join(', ')}. Compile it again with --target ${targets.join(',')}, or give the workflow.json.`);
    }
    return { ok: true, tree, from: 'harness' };
  }
  const r = readWorkflow(path);
  if (!r.ok) return r;
  const c = compile(r.json, { kit: KIT, compilerVersion: COMPILER_VERSION, ...(targets ? { targets } : {}) });
  return c.ok && c.tree ? { ok: true, tree: c.tree, from: 'workflow' } : { ok: false, diagnostics: c.diagnostics };
}

/** The targets a compiled harness is for (its harness.lock.json; older harnesses: claude). */
export function harnessTargets(tree: FileTree): string[] {
  try {
    const lock = JSON.parse(tree.files.find((f) => f.path === 'harness.lock.json')?.content ?? '{}') as { targets?: unknown };
    if (Array.isArray(lock.targets) && lock.targets.every((t) => typeof t === 'string')) return lock.targets as string[];
  } catch {
    /* readHarness already refused bad JSON */
  }
  return ['claude'];
}

function pruneDirs(root: string, rel: string): void {
  let d = dirname(rel);
  while (d && d !== '.') {
    try {
      if (readdirSync(join(root, d)).length) return;
      rmdirSync(join(root, d));
    } catch {
      return;
    }
    d = dirname(d);
  }
}

export interface WriteResult {
  written: number;
  removed: string[];
}

/**
 * Write a compiled tree into `out`. A non-empty folder must hold a harness.lock.json (a previous
 * compile), whose files that are gone from the new tree are removed; any other non-empty folder
 * is refused unless `force` (then nothing in it is removed). Files the tree marks executable (the kit's
 * `.sh` scripts, script steps) get mode 755, the rest 644.
 */
export function writeTree(out: string, tree: FileTree, force: boolean): WriteResult {
  if (existsSync(out) && !isDir(out)) throw new InputError(`${out} is a file. Give --out a folder (it is created if missing).`);
  const removed: string[] = [];
  if (isDir(out) && readdirSync(out).length) {
    if (existsSync(join(out, 'harness.lock.json'))) {
      let previous: FileTree | undefined;
      try {
        previous = readHarness(out);
      } catch {
        if (!force) throw new InputError(`${out}/harness.lock.json is not valid JSON, so the folder cannot be updated safely. Empty the folder, or pass --force.`, 1);
      }
      const keep = new Set(tree.files.map((f) => f.path));
      for (const f of previous?.files ?? []) if (!keep.has(f.path)) removed.push(f.path);
    } else if (!force) {
      throw new InputError(
        `${out} is not empty and has no harness.lock.json, so it is not a harness flowbench wrote. ` +
          'Pick an empty or new folder, or pass --force to write into it anyway.',
        1,
      );
    }
  }
  mkdirSync(out, { recursive: true });
  for (const p of removed) rmSync(join(out, p), { force: true });
  for (const p of removed) pruneDirs(out, p);
  for (const f of tree.files) {
    const abs = join(out, f.path);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, f.content);
    chmodSync(abs, f.executable ? 0o755 : 0o644);
  }
  return { written: tree.files.length, removed };
}
