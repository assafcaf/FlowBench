/**
 * Golden: compile(fixtures/pad-like/workflow.json) equals fixtures/pad-like/<golden>/ byte for
 * byte for every generated file, for each target set: `golden/` (Claude, the default),
 * `golden-codex/`, `golden-pi/` and `golden-multi/` (all three). Kit files are compared to the
 * kit passed in (a stub here), so kit edits never churn a golden. `npm run golden:update`
 * (UPDATE_GOLDEN=1) rewrites the folders.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { FileEntry } from '@flowbench/schema';
import { compile, ownerOf, targetOf } from '../src/index.js';
import { COMPILER_VERSION, KIT_STUB, forTargets } from './kit-stub.js';
import { must } from '../src/fault.js';

const FIXTURE = fileURLToPath(new URL('../../../fixtures/pad-like/', import.meta.url));
const UPDATE = process.env['UPDATE_GOLDEN'] === '1';
const load = (name: string) => JSON.parse(readFileSync(join(FIXTURE, name), 'utf8')) as unknown;
/** workflow.json is the Claude harness; workflow.targets.json adds `harness.targets` with model
 *  alias maps and one agent's own `models`, compiled for each target set. */
const SRC = load('workflow.json');
const MULTI_SRC = load('workflow.targets.json');
/** The same for Codex alone: there its agents keep no hooks, which Codex does not run in an engine run (T10, QA P15-5). */
const CODEX_SRC = forTargets(MULTI_SRC, ['codex']);

const SETS: Array<{ dir: string; src: unknown; targets?: string[] }> = [
  { dir: 'golden', src: SRC },
  { dir: 'golden-codex', src: CODEX_SRC, targets: ['codex'] },
  { dir: 'golden-pi', src: MULTI_SRC, targets: ['pi'] },
  { dir: 'golden-multi', src: MULTI_SRC, targets: ['claude', 'codex', 'pi'] },
];

function walk(root: string, dir = root): string[] {
  let out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    out = statSync(p).isDirectory() ? out.concat(walk(root, p)) : out.concat(relative(root, p).split('\\').join('/'));
  }
  return out;
}

const isKit = (f: FileEntry) => f.sources.every((s) => s.kind === 'kit');
function generatedFor(targets?: string[]): FileEntry[] {
  const r = compile(CODEX_SRC, { kit: KIT_STUB, compilerVersion: COMPILER_VERSION, ...(targets ? { targets } : {}) });
  if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
  return must(r.tree, 'r.tree').files.filter((f) => !isKit(f));
}

for (const set of SETS) {
  describe(set.dir, () => {
    const GOLDEN = join(FIXTURE, set.dir);
    const r = compile(set.src, { kit: KIT_STUB, compilerVersion: COMPILER_VERSION, ...(set.targets ? { targets: set.targets } : {}) });
    const files = must(r.tree, 'r.tree').files;
    const generated = files.filter((f) => !isKit(f));

    if (UPDATE) {
      rmSync(GOLDEN, { recursive: true, force: true });
      for (const f of generated) {
        mkdirSync(dirname(join(GOLDEN, f.path)), { recursive: true });
        writeFileSync(join(GOLDEN, f.path), f.content);
      }
    }

    it('has the same generated files as the golden folder', () => {
      expect(existsSync(GOLDEN) ? walk(GOLDEN).sort() : []).toEqual(generated.map((f) => f.path).sort());
    });

    it.each(generated.map((f) => [f.path, f] as const))('%s matches the golden byte for byte', (path, f) => {
      expect(f.content).toBe(readFileSync(join(GOLDEN, path), 'utf8'));
    });

    it('kit files equal the kit passed in', () => {
      const kit = files.filter(isKit);
      expect(kit.map((f) => f.path).sort()).toEqual(Object.keys(KIT_STUB.files).sort());
      for (const f of kit) expect(f.content).toBe(must(KIT_STUB.files[f.path], 'KIT_STUB.files[f.path]').content);
    });
  });
}

/** Files that describe the target set itself (or every file, or the folders it writes), so they differ per set by design. */
const PER_SET = new Set(['README.md', 'harness.lock.json', 'origins.json', 'payload/gitattributes.lines']);

describe('emitted once', () => {
  // the same source compiled for one target at a time (one every target compiles: no hooks, T10)
  const single = new Map(['claude', 'codex', 'pi'].map((t) => [t, new Map(generatedFor([t]).map((f) => [f.path, f.content]))]));
  const multi = generatedFor(['claude', 'codex', 'pi']);

  it('every file of the three-target harness is byte-identical to the same file of a one-target harness', () => {
    const odd: string[] = [];
    for (const f of multi) {
      if (PER_SET.has(f.path)) continue;
      const same = [...single.values()].filter((m) => m.has(f.path));
      if (!same.length || same.some((m) => m.get(f.path) !== f.content)) odd.push(f.path);
    }
    expect(odd).toEqual([]);
  });

  it('a target-owned file comes only from its own target; shared files are shared', () => {
    for (const f of multi) {
      const owner = ownerOf(targetOf(f.path) ?? f.path);
      if (owner === 'shared') continue;
      expect(must(single.get(owner), 'single.get(owner)').has(f.path), `${f.path} (owner ${owner})`).toBe(true);
      for (const [t, files] of single) if (t !== owner) expect(files.has(f.path), `${f.path} (owner ${owner}) in ${t}`).toBe(false);
    }
  });
});
