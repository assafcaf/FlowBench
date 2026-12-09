/**
 * What the Compiler's tests share: the real kit (loaded across its boundary and proven, as a
 * composition root passes it in), real workflow documents from examples/ and fixtures/, request
 * envelopes, and a reference applier of the contract's effects on a folder.
 */
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CompilerAnswers, NODE_MINIMUM, DRESS_BASE_DIRS, DRESS_STATE_PATHS, WorkflowDocument, type CompilerAnswer, type CompilerQueryType, type Effect, type RepoSnapshot, type Result } from '@flowbench/contracts';
import { expect } from 'vitest';
import { splitBuild } from '@flowbench/core';
import { openCompiler, type Compiler } from '../src/index.js';

export const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/**
 * The kit, loaded at run time: `@flowbench/kit` is not under the engineering standard, so its source
 * is not compiled under the strict settings here; what it exports is proven by `openCompiler`.
 */
export async function kit(): Promise<unknown> {
  const name = '@flowbench/kit';
  const m: unknown = await import(/* @vite-ignore */ name);
  if (typeof m !== 'object' || m === null || !('KIT' in m)) throw new Error(`${name} has no KIT`);
  return m.KIT;
}

/** A Compiler on the real kit, with every fault it reports kept. */
export async function compiler(): Promise<{ compiler: Compiler; errors: Error[] }> {
  const errors: Error[] = [];
  const opened = openCompiler({ nodeVersion: NODE_MINIMUM, env: {}, kit: await kit(), onError: (e) => errors.push(e), version: '0.1.0' });
  if (!opened.ok) throw new Error(opened.error.message);
  return { compiler: opened.value, errors };
}

const json = (path: string): unknown => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));

/** The documents the tests compile, and the golden run plan the engine's simulator reads for each. */
export const EXAMPLES = {
  mini: { doc: 'examples/dogfood/mini.workflow.json', plan: 'examples/dogfood/mini.runplan.json' },
  feature: { doc: 'examples/dogfood/feature.workflow.json', plan: 'examples/dogfood/feature.runplan.json' },
  copies: { doc: 'examples/dogfood/copies.workflow.json', plan: 'examples/dogfood/copies.runplan.json' },
  stress: { doc: 'examples/dogfood/stress.workflow.json', plan: 'examples/dogfood/stress.runplan.json' },
  'pad-like': { doc: 'fixtures/pad-like/workflow.json', plan: 'fixtures/pad-like/runplan.json' },
} as const;
export type ExampleName = keyof typeof EXAMPLES;
export const NAMES = ['mini', 'feature', 'copies', 'stress', 'pad-like'] as const satisfies readonly ExampleName[];

/** A real workflow document, freshly read (a test may change its copy). */
export function doc(name: ExampleName): WorkflowDocument {
  return docAt(EXAMPLES[name].doc);
}

/** The workflow document at `path`, relative to the repository's root. */
export function docAt(path: string): WorkflowDocument {
  return WorkflowDocument.parse(json(path));
}

/** The raw JSON at `path`, relative to the repository's root. */
export function rawAt(path: string): unknown {
  return json(path);
}

export function goldenPlan(name: ExampleName): unknown {
  return json(EXAMPLES[name].plan);
}

/** The same value with every object's keys in the reverse order. */
export function reversed(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(reversed);
  if (typeof v !== 'object' || v === null) return v;
  return Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reversed(x)]));
}

let n = 0;
/** A request envelope of `type` with `body`. */
export function req(type: string, body: unknown, extra: Record<string, unknown> = {}): unknown {
  n += 1;
  return { id: `r${String(n)}`, type, v: 1, at: '2026-12-02T09:00:00Z', by: { client: 'test' }, body, ...extra };
}

/** Ask, expect an answer, and prove it by the contract a client reads it with. */
export function ask(c: Compiler, type: 'plan.compile', body: unknown): CompilerAnswer<'plan.compile'>;
export function ask(c: Compiler, type: 'harness.compile', body: unknown): CompilerAnswer<'harness.compile'>;
export function ask(c: Compiler, type: 'dress.reads', body: unknown): CompilerAnswer<'dress.reads'>;
export function ask(c: Compiler, type: 'dress.plan', body: unknown): CompilerAnswer<'dress.plan'>;
export function ask(c: Compiler, type: 'undress.plan', body: unknown): CompilerAnswer<'undress.plan'>;
export function ask(c: Compiler, type: 'install.reads', body: unknown): CompilerAnswer<'install.reads'>;
export function ask(c: Compiler, type: 'install.plan', body: unknown): CompilerAnswer<'install.plan'>;
export function ask(c: Compiler, type: CompilerQueryType, body: unknown): unknown {
  const r = c.handle(req(type, body));
  if (!r.ok) throw new Error(`${type} refused: ${r.error.code} ${r.error.message}`);
  return CompilerAnswers[type].parse(r.value);
}

/** Ask, and expect a refusal with `code`; its message is returned. */
export function refused(r: Result<unknown>, code: string): string {
  expect(r.ok).toBe(false);
  if (r.ok) throw new Error('answered');
  expect(r.error.code).toBe(code);
  return r.error.message;
}

/* ─────────── a folder as a repository ─────────── */

export function tempDir(prefix = 'fb-compiler-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** Every file under `dir`, path → text (with LF), skipping `.git`. */
export function treeOf(dir: string, rel = ''): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(join(dir, rel))) return out;
  for (const name of readdirSync(join(dir, rel)).sort()) {
    if (name === '.git') continue;
    const r = rel === '' ? name : `${rel}/${name}`;
    const st = lstatSync(join(dir, r));
    if (st.isDirectory()) Object.assign(out, treeOf(dir, r));
    else out[r] = readFileSync(join(dir, r), 'utf8');
  }
  return out;
}

/** Every file's mode bits under `dir`, path → "755" or "644" (owner execute bit). */
export function modesOf(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of Object.keys(treeOf(dir))) out[p] = (statSync(join(dir, p)).mode & 0o100) !== 0 ? '755' : '644';
  return out;
}

export function writeTree(dir: string, files: Record<string, string>): void {
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), c);
  }
}

/** Read what the contract says an applier reads: the state files, the base folders, and `paths`. */
export function snapshotOf(dir: string, paths: readonly string[], git: RepoSnapshot['git'] = { isRepo: true, dirtyPaths: [] }): RepoSnapshot {
  const read = (p: string): string | undefined => (existsSync(join(dir, p)) && statSync(join(dir, p)).isFile() ? readFileSync(join(dir, p), 'utf8') : undefined);
  const locks: RepoSnapshot['locks'] = [];
  for (const path of DRESS_STATE_PATHS) {
    const text = read(path);
    if (text !== undefined) locks.push({ path, text });
  }
  const files: Record<string, string> = {};
  for (const p of paths) {
    const text = read(p);
    if (text !== undefined) files[p] = text;
  }
  const base: RepoSnapshot['base'] = [];
  for (const d of DRESS_BASE_DIRS) for (const [path, text] of Object.entries(treeOf(join(dir, d)))) base.push({ dir: d, path, text });
  return { locks, files, base, git };
}

function prune(dir: string, rel: string): void {
  for (let d = dirname(rel); d !== '.' && d !== ''; d = dirname(d)) {
    const abs = join(dir, d);
    if (!existsSync(abs) || readdirSync(abs).length > 0) return;
    rmdirSync(abs);
  }
}

/** The reference applier: the contract's effects, in order, on a folder (docs/compiler-spec.md §5). */
export function apply(dir: string, effects: readonly Effect[]): void {
  for (const e of effects) {
    const abs = join(dir, e.path);
    switch (e.op) {
      case 'write': {
        const existed = existsSync(abs);
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, e.content);
        if (e.mode === 'exec') chmodSync(abs, 0o755);
        else if (e.mode === 'plain' || !existed) chmodSync(abs, 0o644);
        break;
      }
      case 'remove':
        rmSync(abs, { force: true });
        prune(dir, e.path);
        break;
      case 'removeTree':
        rmSync(abs, { recursive: true, force: true });
        prune(dir, e.path);
        break;
    }
  }
}

/** A harness's files as `harness.compile` answers them. */
type Files = Extract<CompilerAnswer<'harness.compile'>, { runnable: true }>['files'];

/** The hash of the whole tree (what a dress lock records), `sha256:<hex>`. */
export function treeHashOf(files: Files): string {
  const over = files.map((f) => `${f.path}\0${f.executable ? '755' : '644'}\0${f.sha256}\n`).join('');
  return `sha256:${createHash('sha256').update(over, 'utf8').digest('hex')}`;
}

/** A version's pin (ADR-0058): the hash of the intent tree, the kit's files left out. */
export async function pinOf(files: Files): Promise<string> {
  const k = (await kit()) as { files: Record<string, unknown> };
  return `sha256:${splitBuild({ files: files.map((f) => ({ ...f, policy: f.policy })) } as never, new Set(Object.keys(k.files))).intent.hash}`;
}
